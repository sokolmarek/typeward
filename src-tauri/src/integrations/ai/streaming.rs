//! Long-lived HTTP streaming for AI providers.
//!
//! One Tauri command (`ai_stream_start`) opens a streaming request and
//! emits parsed `ChatChunk` events to the frontend over a dedicated
//! channel per stream id. A companion command (`ai_stream_abort`)
//! tears down the in-flight task.
//!
//! Frontend builds an AsyncIterable around the event channel; from the
//! caller's perspective the API is `for await (const chunk of
//! aiStream(req))` — same shape across all providers.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use thiserror::Error;
use tokio::sync::oneshot;

use crate::integrations::http::{
    AuthRef, HttpError, OutboundRedirect, build_outbound_request, outbound_client_builder,
    short_server_text,
};
use crate::panic_guard::contain;

const MAX_AI_ERROR_BODY_BYTES: usize = 64 * 1024;
const MAX_STREAM_BUFFER_BYTES: usize = 2 * 1024 * 1024;
const MAX_STREAM_ID_LEN: usize = 80;

/// What flavor of stream encoding the provider speaks. Each variant
/// gets its own line/event parser in [`parse_event`].
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AiStreamFormat {
    /// Anthropic Messages API SSE — `event: <name>\ndata: <json>\n\n`,
    /// content lives under `delta.text` in `content_block_delta` events.
    AnthropicSse,
    /// OpenAI Chat Completions SSE — `data: <json>\n\n`, content under
    /// `choices[0].delta.content`. Terminates with `data: [DONE]`.
    OpenAiSse,
    /// Gemini's `streamGenerateContent` — JSON array streamed as
    /// length-delimited events. We parse each top-level object's
    /// `candidates[0].content.parts[0].text`.
    GeminiSse,
    /// Ollama's `/api/chat` — NDJSON, one object per line, content
    /// under `message.content`, final object carries `done: true`.
    OllamaNdjson,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamRequest {
    /// Caller-generated id used to route chunk events back. Must be
    /// unique among in-flight streams.
    pub stream_id: String,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: String,
    pub format: AiStreamFormat,
    #[serde(default)]
    pub auth_ref: Option<AuthRef>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ChunkEvent {
    pub stream_id: String,
    /// One of "delta" (text increment), "done" (stream finished), or
    /// "error" (terminal failure — frontend should stop iterating).
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// With "done": the provider hit its length limit, so text is missing.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cut_off: bool,
}

#[derive(Debug, Error, Serialize)]
pub enum AiError {
    #[error("invalid method: {0}")]
    InvalidMethod(String),
    #[error("blocked outbound request: {0}")]
    BlockedRequest(String),
    #[error("invalid stream id: {0}")]
    InvalidStreamId(String),
    #[error("stream already running: {0}")]
    DuplicateStream(String),
    #[error("credential lookup failed: {0}")]
    Credential(String),
}

fn ai_error_from_http(e: HttpError) -> AiError {
    match e {
        HttpError::InvalidMethod(m) => AiError::InvalidMethod(m),
        HttpError::Credential(m) => AiError::Credential(m),
        other => AiError::BlockedRequest(other.to_string()),
    }
}

/// How a stream task ended, so the completion arm knows whether to emit a
/// terminal event. An aborted stream stays silent — the consumer tore down
/// first, so emitting into a dead channel is noise.
#[derive(Debug, PartialEq)]
enum StreamEnd {
    Completed { cut_off: bool },
    Aborted,
}

/// Active streams keyed by `stream_id`. Drops the sender → the task's
/// `select!` arm fires and the request is aborted. Held by Tauri's
/// `manage`d state so it survives across IPC invocations.
#[derive(Default)]
pub struct AiStreamManager {
    handles: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

/// Shared streaming client, mirroring `integrations::http`'s static client so
/// consecutive chat messages reuse the pooled TLS connection instead of paying
/// a fresh TCP+TLS handshake per stream. The allowlist redirect policy MUST
/// stay installed here — it re-validates every redirect hop (SSRF guard).
fn stream_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        outbound_client_builder(OutboundRedirect::Allowlist)
            .connect_timeout(std::time::Duration::from_secs(10))
            .pool_idle_timeout(Some(std::time::Duration::from_secs(90)))
            // Deliberately no total `.timeout()`: streams are long-lived and a
            // whole-request deadline would kill slow chat completions mid-flight.
            // A per-read (idle) timeout instead bounds the gap BETWEEN chunks, so
            // an allowlisted-but-misbehaving endpoint that completes the TLS
            // handshake then withholds/trickles bytes can't pin the spawned task
            // and pooled connection open indefinitely. reqwest's read_timeout
            // also covers time-to-first-byte, so this must clear a reasoning
            // model's pre-first-token silence (o-series high-effort, a slow local
            // Ollama on CPU) — 300s is generous for that while still bounding a
            // full stall. Providers that emit keep-alive/ping events reset it.
            .read_timeout(std::time::Duration::from_secs(300))
            .build()
            .expect("ai stream client init")
    })
}

#[tauri::command]
pub async fn ai_stream_start(
    req: AiStreamRequest,
    app: AppHandle,
    manager: tauri::State<'_, Arc<AiStreamManager>>,
) -> Result<(), String> {
    contain(async {
        ai_stream_start_inner(req, app, manager)
            .await
            .map_err(|e| e.to_string())
    })
    .await
}

async fn ai_stream_start_inner(
    req: AiStreamRequest,
    app: AppHandle,
    manager: tauri::State<'_, Arc<AiStreamManager>>,
) -> Result<(), AiError> {
    validate_stream_id(&req.stream_id)?;

    // Routes auth through the shared outbound builder, so keyring resolution
    // and (for OAuth-bundle services) pre-emptive refresh match `http_request`.
    let builder = build_outbound_request(
        stream_client(),
        &req.method,
        &req.url,
        &req.headers,
        req.auth_ref.as_ref(),
        Some(&req.body),
    )
    .await
    .map_err(ai_error_from_http)?;

    let (abort_tx, abort_rx) = oneshot::channel::<()>();
    {
        let mut handles = manager.handles.lock().unwrap_or_else(|e| e.into_inner());
        if handles.contains_key(&req.stream_id) {
            return Err(AiError::DuplicateStream(req.stream_id));
        }
        handles.insert(req.stream_id.clone(), abort_tx);
    }

    let stream_id = req.stream_id.clone();
    let format = req.format;
    let app_for_task = app.clone();
    let manager_arc: Arc<AiStreamManager> = manager.inner().clone();

    tokio::spawn(async move {
        // Contained, because the chat waits for a terminal event.
        let outcome = contain(run_stream(builder, abort_rx, format, |delta| {
            emit_delta(&app_for_task, &stream_id, delta)
        }))
        .await;
        manager_arc
            .handles
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&stream_id);

        let final_event = match outcome {
            Ok(StreamEnd::Completed { cut_off }) => Some(ChunkEvent {
                stream_id: stream_id.clone(),
                kind: "done",
                delta: None,
                error: None,
                cut_off,
            }),
            Ok(StreamEnd::Aborted) => None,
            Err(err) => Some(ChunkEvent {
                stream_id: stream_id.clone(),
                kind: "error",
                delta: None,
                error: Some(err),
                cut_off: false,
            }),
        };
        if let Some(event) = final_event {
            let _ =
                app_for_task.emit_to(crate::ipc_guard::MAIN_LABEL, &event_name(&stream_id), event);
        }
    });

    Ok(())
}

/// Tear down an in-flight stream. Idempotent: an unknown id (already finished or
/// torn down) is a no-op success, so a consumer can abort on every generator
/// disposal without racing the task's own completion.
#[tauri::command]
pub fn ai_stream_abort(
    stream_id: String,
    manager: tauri::State<'_, Arc<AiStreamManager>>,
) -> Result<(), String> {
    if let Some(tx) = manager
        .handles
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&stream_id)
    {
        // Dropping the sender alone would fire the task's abort arm; the send is
        // the fast path. Either way the `select!` resolves and the request is
        // dropped, aborting the upstream connection.
        let _ = tx.send(());
    }
    Ok(())
}

fn event_name(stream_id: &str) -> String {
    format!("ai-stream:{stream_id}")
}

fn validate_stream_id(stream_id: &str) -> Result<(), AiError> {
    if stream_id.is_empty()
        || stream_id.len() > MAX_STREAM_ID_LEN
        || !stream_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(AiError::InvalidStreamId(stream_id.to_string()));
    }
    Ok(())
}

/// Pump bytes through the right parser and hand every piece of text to `emit`.
/// Returns `Err` on terminal failure; ok on graceful end.
async fn run_stream(
    builder: reqwest::RequestBuilder,
    mut abort_rx: oneshot::Receiver<()>,
    format: AiStreamFormat,
    mut emit: impl FnMut(&str),
) -> Result<StreamEnd, String> {
    // A model can think for minutes before the headers arrive, and Stop has to
    // end the request then too.
    let response = tokio::select! {
        _ = &mut abort_rx => return Ok(StreamEnd::Aborted),
        sent = builder.send() => sent.map_err(|e| format!("send failed: {e}"))?,
    };
    let status = response.status();
    if !status.is_success() {
        let body = read_text_capped(response, MAX_AI_ERROR_BODY_BYTES)
            .await
            .unwrap_or_default();
        return Err(provider_error(status.as_u16(), &body));
    }

    let mut stream = response.bytes_stream();
    let mut reply = Reply::new(format);
    loop {
        tokio::select! {
            _ = &mut abort_rx => return Ok(StreamEnd::Aborted),
            chunk = stream.next() => match chunk {
                Some(Ok(bytes)) => reply.push(&bytes, &mut emit)?,
                // The connection can break after the last event. The reply is
                // whole then.
                Some(Err(e)) if reply.ended.is_none() => return Err(format!("stream read: {e}")),
                Some(Err(_)) | None => {
                    let cut_off = reply.finish(&mut emit)?;
                    return Ok(StreamEnd::Completed { cut_off });
                }
            }
        }
    }
}

/// One reply on its way in: raw bytes go in, text comes out.
struct Reply {
    format: AiStreamFormat,
    buffer: String,
    /// The start of a character whose other bytes are still on the way.
    carry: Vec<u8>,
    /// The last chunk ended in a CR that may be half of a CRLF.
    pending_cr: bool,
    /// Set once the provider said that the reply is over. True when it stopped
    /// at a length limit.
    ended: Option<bool>,
}

impl Reply {
    fn new(format: AiStreamFormat) -> Self {
        Self {
            format,
            buffer: String::new(),
            carry: Vec::new(),
            pending_cr: false,
            ended: None,
        }
    }

    fn push(&mut self, chunk: &[u8], emit: &mut impl FnMut(&str)) -> Result<(), String> {
        let text = decode_utf8_chunk(&mut self.carry, chunk);
        if self.buffer.len() + text.len() > MAX_STREAM_BUFFER_BYTES {
            return Err(format!(
                "stream event exceeded cap of {MAX_STREAM_BUFFER_BYTES} bytes"
            ));
        }
        self.append(&text);
        while let Some(end) = next_event_end(&self.buffer, self.format) {
            let event: String = self.buffer.drain(..end).collect();
            self.take(&event, emit)?;
        }
        Ok(())
    }

    /// Event streams may end their lines with LF, CR or CRLF, and Gemini uses
    /// CRLF. Everything after this sees LF only.
    fn append(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let rest = match (self.pending_cr, text.strip_prefix('\n')) {
            (true, Some(rest)) => rest,
            _ => text,
        };
        self.pending_cr = text.ends_with('\r');
        self.buffer
            .push_str(&rest.replace("\r\n", "\n").replace('\r', "\n"));
    }

    /// The connection closed. True when the reply stopped at a length limit.
    fn finish(mut self, emit: &mut impl FnMut(&str)) -> Result<bool, String> {
        // A leftover carry at EOF is a genuinely truncated sequence, so it
        // shows as a replacement char instead of disappearing.
        let tail = String::from_utf8_lossy(&std::mem::take(&mut self.carry)).into_owned();
        self.append(&tail);
        let rest = std::mem::take(&mut self.buffer);
        if !rest.trim().is_empty() {
            self.take(&rest, emit)?;
        }
        self.ended.ok_or_else(|| {
            "The AI provider closed the connection before the reply was complete.".into()
        })
    }

    fn take(&mut self, event: &str, emit: &mut impl FnMut(&str)) -> Result<(), String> {
        for part in parse_event(event, self.format) {
            match part {
                Part::Text(text) => emit(&text),
                Part::End { cut_off } => {
                    self.ended = Some(cut_off || self.ended == Some(true));
                }
                Part::Error(message) => return Err(message),
            }
        }
        Ok(())
    }
}

/// What one event of a stream says.
#[derive(Debug, PartialEq)]
enum Part {
    Text(String),
    End { cut_off: bool },
    Error(String),
}

/// A provider's own word for why the reply is over.
fn end_of_reply(reason: &str) -> Part {
    match reason.to_ascii_lowercase().as_str() {
        "stop" | "end_turn" | "stop_sequence" | "tool_use" | "tool_calls" | "function_call"
        | "pause_turn" | "load" | "unload" => Part::End { cut_off: false },
        "length" | "max_tokens" | "model_context_window_exceeded" => Part::End { cut_off: true },
        // A content filter, mostly. The text so far is not the whole reply.
        _ => Part::Error(format!(
            "The AI provider stopped this reply (reason: {}).",
            short_server_text(reason)
        )),
    }
}

/// The error object of a provider, which arrives as the whole body of a failed
/// request or in the middle of a stream. `None` when there is no error in it,
/// and an empty text when it carries no message.
fn error_message(json: &serde_json::Value) -> Option<String> {
    // Gemini wraps the object in an array, Ollama puts the text directly in
    // `error`.
    let error = json.get(0).unwrap_or(json).get("error")?;
    if error.is_null() {
        return None;
    }
    let message = error.get("message").unwrap_or(error).as_str();
    Some(message.map(short_server_text).unwrap_or_default())
}

/// Every provider words this differently, and none says what to do about it.
fn too_long_for_model(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    [
        "context length",
        "context window",
        "context size",
        "prompt is too long",
    ]
    .iter()
    .any(|phrase| message.contains(phrase))
}

const TOO_LONG_MESSAGE: &str = "This is more text than the model can take in at once. Send a shorter passage, start a new conversation, or raise the context length of the model.";

fn error_part(json: &serde_json::Value) -> Option<Part> {
    let message = error_message(json)?;
    Some(Part::Error(if message.is_empty() {
        "The AI provider stopped with an error.".into()
    } else if too_long_for_model(&message) {
        TOO_LONG_MESSAGE.into()
    } else {
        format!("The AI provider stopped with an error: {message}")
    }))
}

/// What the user sees for a failed request. The body can echo the prompt or the
/// key, so only the provider's own error message is taken from it.
fn provider_error(status: u16, body: &str) -> String {
    if status == 401 {
        return "The AI provider did not accept the API key (status 401).".into();
    }
    let json: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    let message = error_message(&json).unwrap_or_default();
    if message.is_empty() {
        format!("The AI provider answered with an error (status {status}).")
    } else if too_long_for_model(&message) {
        TOO_LONG_MESSAGE.into()
    } else {
        format!("The AI provider answered with an error (status {status}): {message}")
    }
}

async fn read_text_capped(mut response: reqwest::Response, cap: usize) -> Result<String, String> {
    if let Some(len) = response.content_length()
        && len > cap as u64
    {
        return Err(format!(
            "response too large: {len} bytes exceeds cap of {cap}"
        ));
    }
    let mut out = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if out.len() + chunk.len() > cap {
            return Err(format!("response exceeded cap of {cap} bytes"));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

fn emit_delta(app: &AppHandle, stream_id: &str, delta: &str) {
    let payload = ChunkEvent {
        stream_id: stream_id.to_string(),
        kind: "delta",
        delta: Some(delta.to_string()),
        error: None,
        cut_off: false,
    };
    let _ = app.emit_to(
        crate::ipc_guard::MAIN_LABEL,
        &event_name(stream_id),
        payload,
    );
}

/// Decode a raw transport chunk whose boundaries need not align with
/// UTF-8 character boundaries (TCP segments split multi-byte characters
/// routinely). An incomplete trailing sequence (at most 3 bytes) is
/// stashed in `carry` and prepended to the next chunk; only genuinely
/// invalid bytes become U+FFFD — surrounding valid data is never dropped.
fn decode_utf8_chunk(carry: &mut Vec<u8>, chunk: &[u8]) -> String {
    let joined: Vec<u8>;
    let mut rest: &[u8] = if carry.is_empty() {
        chunk
    } else {
        let mut bytes = std::mem::take(carry);
        bytes.extend_from_slice(chunk);
        joined = bytes;
        &joined
    };
    let mut out = String::new();
    loop {
        match std::str::from_utf8(rest) {
            Ok(s) => {
                out.push_str(s);
                break;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                // The prefix up to `valid_up_to` is proven valid; re-check
                // instead of reaching for `from_utf8_unchecked`.
                out.push_str(std::str::from_utf8(&rest[..valid]).expect("valid utf-8 prefix"));
                match e.error_len() {
                    Some(n) => {
                        out.push('\u{FFFD}');
                        rest = &rest[valid + n..];
                    }
                    None => {
                        carry.extend_from_slice(&rest[valid..]);
                        break;
                    }
                }
            }
        }
    }
    out
}

/// Returns the byte index past the end of the next complete event in
/// `buf`, or `None` if no full event is buffered yet.
fn next_event_end(buf: &str, format: AiStreamFormat) -> Option<usize> {
    match format {
        AiStreamFormat::AnthropicSse | AiStreamFormat::OpenAiSse | AiStreamFormat::GeminiSse => {
            buf.find("\n\n").map(|i| i + 2)
        }
        AiStreamFormat::OllamaNdjson => buf.find('\n').map(|i| i + 1),
    }
}

/// What a single buffered event says. Empty for keepalives and control events.
fn parse_event(raw: &str, format: AiStreamFormat) -> Vec<Part> {
    match format {
        AiStreamFormat::AnthropicSse => parse_anthropic(raw),
        AiStreamFormat::OpenAiSse => parse_openai(raw),
        AiStreamFormat::GeminiSse => parse_gemini(raw),
        AiStreamFormat::OllamaNdjson => parse_ollama(raw),
    }
}

/// The value of a `name: value` line. The space after the colon is optional.
fn sse_value<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    let rest = line.strip_prefix(name)?.strip_prefix(':')?;
    Some(rest.strip_prefix(' ').unwrap_or(rest))
}

/// The `data` lines of an event, joined the way the format says.
fn sse_data(raw: &str) -> String {
    raw.lines()
        .filter_map(|line| sse_value(line, "data"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn text_at(payload: &serde_json::Value, pointer: &str) -> Option<Part> {
    let text = payload.pointer(pointer)?.as_str()?;
    (!text.is_empty()).then(|| Part::Text(text.to_string()))
}

fn end_at(payload: &serde_json::Value, pointer: &str) -> Option<Part> {
    payload.pointer(pointer)?.as_str().map(end_of_reply)
}

fn parse_anthropic(raw: &str) -> Vec<Part> {
    let event = raw.lines().find_map(|line| sse_value(line, "event"));
    let Ok(payload) = serde_json::from_str::<serde_json::Value>(&sse_data(raw)) else {
        return Vec::new();
    };
    let part = match event.map(str::trim) {
        Some("content_block_delta") => text_at(&payload, "/delta/text"),
        Some("message_delta") => end_at(&payload, "/delta/stop_reason"),
        Some("message_stop") => Some(Part::End { cut_off: false }),
        Some("error") => error_part(&payload),
        _ => None,
    };
    part.into_iter().collect()
}

fn parse_openai(raw: &str) -> Vec<Part> {
    let mut parts = Vec::new();
    for data in raw.lines().filter_map(|line| sse_value(line, "data")) {
        let data = data.trim();
        if data == "[DONE]" {
            parts.push(Part::End { cut_off: false });
            break;
        }
        let Ok(payload) = serde_json::from_str::<serde_json::Value>(data) else {
            continue;
        };
        parts.extend(error_part(&payload));
        parts.extend(text_at(&payload, "/choices/0/delta/content"));
        parts.extend(end_at(&payload, "/choices/0/finish_reason"));
    }
    parts
}

fn parse_gemini(raw: &str) -> Vec<Part> {
    // JSON objects separated by blank lines. Some proxies leave the `data:`
    // prefix out.
    let cleaned = raw
        .lines()
        .map(|line| sse_value(line, "data").unwrap_or(line))
        .collect::<Vec<_>>()
        .join("\n");
    let trimmed = cleaned.trim().trim_start_matches(',').trim();
    let trimmed = trimmed.trim_start_matches('[').trim_end_matches(']');
    let Ok(payload) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return Vec::new();
    };
    let mut parts: Vec<Part> = error_part(&payload).into_iter().collect();
    // A refused prompt has no candidate, only the reason for the refusal.
    parts.extend(end_at(&payload, "/promptFeedback/blockReason"));
    if let Some(pieces) = payload
        .pointer("/candidates/0/content/parts")
        .and_then(|v| v.as_array())
    {
        // A thinking model sends its thoughts as parts of their own.
        parts.extend(
            pieces
                .iter()
                .filter(|piece| piece.get("thought").and_then(|v| v.as_bool()) != Some(true))
                .filter_map(|piece| text_at(piece, "/text")),
        );
    }
    parts.extend(end_at(&payload, "/candidates/0/finishReason"));
    parts
}

fn parse_ollama(raw: &str) -> Vec<Part> {
    let Ok(payload) = serde_json::from_str::<serde_json::Value>(raw.trim()) else {
        return Vec::new();
    };
    let mut parts: Vec<Part> = error_part(&payload).into_iter().collect();
    parts.extend(text_at(&payload, "/message/content"));
    if payload.get("done").and_then(|v| v.as_bool()) == Some(true) {
        // Older daemons send no reason.
        parts.push(end_at(&payload, "/done_reason").unwrap_or(Part::End { cut_off: false }));
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Feeds the chunks of a response through the reader as the network would.
    fn read(format: AiStreamFormat, chunks: &[&str]) -> (String, Result<bool, String>) {
        let mut text = String::new();
        let mut emit = |delta: &str| text.push_str(delta);
        let mut reply = Reply::new(format);
        let mut pushed = Ok(());
        for chunk in chunks {
            pushed = pushed.and_then(|()| reply.push(chunk.as_bytes(), &mut emit));
        }
        let end = pushed.and_then(|()| reply.finish(&mut emit));
        (text, end)
    }

    const ANTHROPIC: &str = "event: message_start\ndata: {\"id\":\"x\"}\n\n\
        event: content_block_delta\ndata: {\"delta\":{\"text\":\"Hello\"}}\n\n\
        event: ping\ndata: {}\n\n\
        event: content_block_delta\ndata: {\"delta\":{\"text\":\" world\"}}\n\n\
        event: message_delta\ndata: {\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n\
        event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";
    const OPENAI: &str = "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"\"},\"finish_reason\":null}]}\n\n\
        data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"},\"finish_reason\":null}]}\n\n\
        data: {\"choices\":[{\"delta\":{\"content\":\" world\"},\"finish_reason\":null}]}\n\n\
        data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n\
        data: [DONE]\n\n";
    const GEMINI: &str = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"let me think\",\"thought\":true},{\"text\":\"Hello\"}]}}]}\n\n\
        data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\" world\"}]},\"finishReason\":\"STOP\"}]}\n\n";
    const OLLAMA: &str = "{\"message\":{\"content\":\"Hello\"},\"done\":false}\n\
        {\"message\":{\"content\":\" world\"},\"done\":false}\n\
        {\"message\":{\"content\":\"\"},\"done\":true,\"done_reason\":\"stop\"}\n";

    const FORMATS: [(AiStreamFormat, &str); 4] = [
        (AiStreamFormat::AnthropicSse, ANTHROPIC),
        (AiStreamFormat::OpenAiSse, OPENAI),
        (AiStreamFormat::GeminiSse, GEMINI),
        (AiStreamFormat::OllamaNdjson, OLLAMA),
    ];

    #[test]
    fn a_whole_reply_reads_the_same_whatever_ends_its_lines() {
        for (format, stream) in FORMATS {
            for newline in ["\n", "\r\n", "\r"] {
                let stream = stream.replace('\n', newline);
                let whole = read(format, &[&stream]);
                assert_eq!(
                    whole,
                    ("Hello world".into(), Ok(false)),
                    "{format:?} {newline:?}"
                );
                // One byte at a time splits every CRLF.
                let bytes: Vec<&str> = stream.split("").collect();
                assert_eq!(read(format, &bytes), whole, "{format:?} {newline:?}");
            }
        }
    }

    #[test]
    fn the_space_after_the_colon_of_an_event_line_is_optional() {
        let tight = ANTHROPIC.replace(": {", ":{").replace("event: ", "event:");
        assert_eq!(
            read(AiStreamFormat::AnthropicSse, &[&tight]).0,
            "Hello world"
        );
        let tight = OPENAI.replace("data: ", "data:");
        assert_eq!(read(AiStreamFormat::OpenAiSse, &[&tight]).0, "Hello world");
    }

    #[test]
    fn an_error_in_the_middle_of_a_reply_is_reported() {
        let overloaded = "{\"error\":{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}";
        for (format, first, error) in [
            (
                AiStreamFormat::AnthropicSse,
                "event: content_block_delta\ndata: {\"delta\":{\"text\":\"Partial\"}}\n\n",
                format!("event: error\ndata: {overloaded}\n\n"),
            ),
            (
                AiStreamFormat::OpenAiSse,
                "data: {\"choices\":[{\"delta\":{\"content\":\"Partial\"}}]}\n\n",
                format!("data: {overloaded}\n\n"),
            ),
            (
                AiStreamFormat::GeminiSse,
                "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Partial\"}]}}]}\n\n",
                format!("data: [{overloaded}]\n\n"),
            ),
            (
                AiStreamFormat::OllamaNdjson,
                "{\"message\":{\"content\":\"Partial\"},\"done\":false}\n",
                "{\"error\":\"Overloaded\"}\n".to_string(),
            ),
        ] {
            let (text, end) = read(format, &[first, &error]);
            assert_eq!(text, "Partial", "{format:?}");
            let message = end.expect_err("the reply is not complete");
            assert!(message.ends_with(": Overloaded"), "{format:?}: {message}");
        }
    }

    #[test]
    fn a_reply_that_hit_a_length_limit_says_so() {
        for (format, stream) in [
            (
                AiStreamFormat::AnthropicSse,
                ANTHROPIC.replace("end_turn", "max_tokens"),
            ),
            (
                AiStreamFormat::OpenAiSse,
                OPENAI.replace("\"stop\"", "\"length\""),
            ),
            (
                AiStreamFormat::GeminiSse,
                GEMINI.replace("STOP", "MAX_TOKENS"),
            ),
            (
                AiStreamFormat::OllamaNdjson,
                OLLAMA.replace("\"stop\"", "\"length\""),
            ),
        ] {
            assert_eq!(
                read(format, &[&stream]),
                ("Hello world".into(), Ok(true)),
                "{format:?}"
            );
        }
    }

    #[test]
    fn a_filtered_reply_names_the_reason() {
        let stream = GEMINI.replace("STOP", "SAFETY");
        let (text, end) = read(AiStreamFormat::GeminiSse, &[&stream]);
        assert_eq!(text, "Hello world");
        assert!(end.unwrap_err().contains("SAFETY"));
        let blocked = "data: {\"promptFeedback\":{\"blockReason\":\"PROHIBITED_CONTENT\"}}\n\n";
        let (_, end) = read(AiStreamFormat::GeminiSse, &[blocked]);
        assert!(end.unwrap_err().contains("PROHIBITED_CONTENT"));
    }

    #[test]
    fn a_connection_that_closes_early_is_not_a_complete_reply() {
        for (format, stream) in FORMATS {
            let cut = stream.find("world").unwrap();
            let end = stream[cut..].find('\n').unwrap() + cut;
            // Gemini's last text and its reason to stop share an event.
            let early = if matches!(format, AiStreamFormat::GeminiSse) {
                &stream[..stream.find("\n\n").unwrap()]
            } else {
                &stream[..end]
            };
            let (text, end) = read(format, &[early]);
            assert!(text.starts_with("Hello"), "{format:?}");
            assert!(end.is_err(), "{format:?}");
        }
        // An old Ollama gives no reason with its last line.
        let old = OLLAMA.replace(",\"done_reason\":\"stop\"", "");
        assert_eq!(read(AiStreamFormat::OllamaNdjson, &[&old]).1, Ok(false));
    }

    #[test]
    fn a_prompt_that_is_too_long_gets_advice() {
        for message in [
            "the input length exceeds the context length",
            "This model's maximum context length is 128000 tokens.",
            "prompt is too long: 210000 tokens > 200000 maximum",
        ] {
            let body = format!("{{\"error\":\"{message}\"}}");
            assert_eq!(provider_error(400, &body), TOO_LONG_MESSAGE);
            let (_, end) = read(AiStreamFormat::OllamaNdjson, &[&body]);
            assert_eq!(end.unwrap_err(), TOO_LONG_MESSAGE);
        }
    }

    #[tokio::test]
    async fn stop_works_before_the_provider_has_answered() {
        // Accepts the connection and never says anything.
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/api/chat", server.local_addr().unwrap());
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let (abort, abort_rx) = oneshot::channel();
        let run = run_stream(
            client.post(url),
            abort_rx,
            AiStreamFormat::OllamaNdjson,
            |_| {},
        );
        let stop = async {
            let connection = server.accept().await.unwrap();
            abort.send(()).unwrap();
            connection
        };
        let (end, _connection) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(run, stop)
        })
        .await
        .expect("Stop must not wait for the headers");
        assert_eq!(end, Ok(StreamEnd::Aborted));
    }

    #[test]
    fn next_event_end_finds_double_newline_for_sse() {
        assert_eq!(
            next_event_end("event: x\ndata: y\n\nleftover", AiStreamFormat::OpenAiSse),
            Some(18),
        );
    }

    #[test]
    fn next_event_end_finds_single_newline_for_ndjson() {
        assert_eq!(
            next_event_end("{\"a\":1}\n{\"b\":2}", AiStreamFormat::OllamaNdjson),
            Some(8),
        );
    }

    #[test]
    fn stream_id_validation_allows_stable_ascii_ids() {
        assert!(validate_stream_id("chat_123-abc").is_ok());
    }

    #[test]
    fn stream_id_validation_rejects_event_name_metacharacters() {
        assert!(validate_stream_id("").is_err());
        assert!(validate_stream_id("chat:123").is_err());
        assert!(validate_stream_id("chat/123").is_err());
    }

    #[test]
    fn utf8_decode_carries_split_two_byte_char_across_chunks() {
        let mut carry = Vec::new();
        assert_eq!(decode_utf8_chunk(&mut carry, b"ab\xC5"), "ab");
        assert_eq!(carry, [0xC5]);
        assert_eq!(decode_utf8_chunk(&mut carry, b"\x99cd"), "\u{159}cd");
        assert!(carry.is_empty());
    }

    #[test]
    fn utf8_decode_carries_split_four_byte_char_across_chunks() {
        let mut carry = Vec::new();
        assert_eq!(decode_utf8_chunk(&mut carry, b"\xF0\x9F"), "");
        assert_eq!(carry, [0xF0, 0x9F]);
        assert_eq!(decode_utf8_chunk(&mut carry, b"\x98\x80!"), "\u{1F600}!");
        assert!(carry.is_empty());
    }

    #[test]
    fn utf8_decode_replaces_invalid_byte_without_dropping_neighbors() {
        let mut carry = Vec::new();
        assert_eq!(decode_utf8_chunk(&mut carry, b"ok\xFFgo"), "ok\u{FFFD}go");
        assert!(carry.is_empty());
    }

    #[test]
    fn utf8_decode_flags_orphaned_lead_byte_as_replacement() {
        let mut carry = vec![0xC5];
        assert_eq!(decode_utf8_chunk(&mut carry, b"abc"), "\u{FFFD}abc");
        assert!(carry.is_empty());
    }

    #[test]
    fn utf8_decode_keeps_incomplete_tail_out_of_output() {
        let mut carry = Vec::new();
        assert_eq!(
            decode_utf8_chunk(&mut carry, b"data: {\"x\":\"\xE2\x9C"),
            "data: {\"x\":\"",
        );
        assert_eq!(carry, [0xE2, 0x9C]);
    }

    #[test]
    fn http_error_maps_to_matching_ai_error() {
        assert!(matches!(
            ai_error_from_http(HttpError::InvalidMethod("BOGUS".into())),
            AiError::InvalidMethod(_)
        ));
        assert!(matches!(
            ai_error_from_http(HttpError::Credential("nope".into())),
            AiError::Credential(_)
        ));
        assert!(matches!(
            ai_error_from_http(HttpError::BlockedUrl("https://evil.test".into())),
            AiError::BlockedRequest(_)
        ));
    }

    #[test]
    fn a_provider_error_shows_its_message_and_never_the_body() {
        let secret = r#""request":{"prompt":"my unpublished thesis"}"#;
        for (body, message) in [
            (
                format!(r#"{{"error":{{"message":"Overloaded","type":"x"}},{secret}}}"#),
                "Overloaded",
            ),
            (
                format!(r#"[{{"error":{{"code":429,"message":"Quota exceeded"}},{secret}}}]"#),
                "Quota exceeded",
            ),
            (
                format!(r#"{{"error":"model 'llama9' not found",{secret}}}"#),
                "model 'llama9' not found",
            ),
        ] {
            let shown = provider_error(429, &body);
            assert!(shown.contains("429") && shown.contains(message), "{shown}");
            assert!(!shown.contains("thesis") && !shown.contains('{'), "{shown}");
        }
        // Nothing usable in the body: the status alone.
        for body in [
            "<html><h1>Bad gateway</h1></html>",
            "",
            "{}",
            "[]",
            "{\"error\":7}",
        ] {
            let shown = provider_error(502, body);
            assert!(
                shown.contains("502") && !shown.contains(['<', '{', '[']),
                "{shown}"
            );
        }
        let long = format!(r#"{{"error":{{"message":"{}"}}}}"#, "é".repeat(5000));
        assert!(provider_error(400, &long).chars().count() < 300);
    }

    #[test]
    fn a_rejected_key_is_not_echoed() {
        let body = r#"{"error":{"message":"Incorrect API key provided: sk-proj-abcd1234"}}"#;
        let shown = provider_error(401, body);
        assert!(
            shown.contains("401") && shown.contains("API key"),
            "{shown}"
        );
        assert!(!shown.contains("sk-proj"), "{shown}");
    }
}
