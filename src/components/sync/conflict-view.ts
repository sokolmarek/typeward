import { fileToKeep, keepsUnsavedText } from "~/integrations/cloud/core";
import type { SyncConflict } from "~/integrations/types";

/** One of the two files, as it is on disk. */
export interface FileVersion {
  hash: string;
  bytes: Uint8Array;
  /** Null when the bytes are not text. */
  text: string | null;
  /** The date on disk; for a version that was moved or fetched, not its own. */
  mtimeMs: number;
}

/** A conflict record next to what is on disk right now. */
export interface ConflictState {
  conflict: SyncConflict;
  /** The file at `conflict.relPath`; null when there is none. */
  original: FileVersion | null;
  copy: FileVersion | null;
}

export interface ConflictChoice {
  label: string;
  /** Which file this choice keeps. The other version is gone afterwards. */
  keep: "original" | "copy";
  /** What to ask first; absent when the choice destroys nothing. */
  confirm?: { message: string; okLabel: string };
}

export interface ConflictView {
  summary: string;
  choices: ConflictChoice[];
}

/** What to call the two files, and when each version was made. */
export function describeVersions(
  state: ConflictState,
): { which: "original" | "copy"; title: string; file: FileVersion; modifiedAt?: number }[] {
  const { conflict, original, copy } = state;
  const untouched = original?.hash === conflict.originalHash;
  let titles: [original: string, copy: string] = ["Current file", "Conflict copy"];
  if (conflict.sidecarHolds === "remote") titles = ["Your version", "The server's version"];
  else if (conflict.sidecarHolds === "local") {
    titles = [
      untouched ? "The server's version" : "Current file",
      untouched || !original ? "Your version" : "Your earlier version",
    ];
  }
  const date = (recorded: number | undefined, file: FileVersion) => {
    const ms = Number.isFinite(recorded) ? recorded : file.mtimeMs;
    return ms ? { modifiedAt: ms } : {};
  };
  return [
    ...(original
      ? [
          {
            which: "original" as const,
            title: titles[0],
            file: original,
            ...date(untouched ? conflict.originalModifiedAt : undefined, original),
          },
        ]
      : []),
    ...(copy
      ? [
          {
            which: "copy" as const,
            title: titles[1],
            file: copy,
            ...date(conflict.copyModifiedAt, copy),
          },
        ]
      : []),
  ];
}

/**
 * The words and choices for one conflict. `unsavedText` means that an open tab
 * of the file has text found in neither version, which some choices throw away.
 */
export function describeConflict(state: ConflictState, unsavedText = false): ConflictView {
  const view = describeFiles(state);
  if (!unsavedText) return view;
  const { conflict } = state;
  return {
    summary: `${view.summary} The open tab also has text that is not saved.`,
    choices: view.choices.map((choice) => {
      if (keepsUnsavedText(conflict, choice.keep)) return choice;
      const question = choice.confirm?.message ?? `${choice.label}?`;
      return {
        ...choice,
        confirm: {
          message: `${question} The unsaved text in the open tab of "${conflict.relPath}" will be lost too.`,
          okLabel: choice.confirm?.okLabel ?? choice.label,
        },
      };
    }),
  };
}

/**
 * "Mine" and "theirs" are used only while it is certain which file holds which:
 * the answer differs per conflict, and both choices delete a version for good.
 */
function describeFiles(state: ConflictState): ConflictView {
  const { conflict } = state;
  const originalHash = state.original?.hash ?? null;
  const file = conflict.relPath;
  const copy = conflict.sidecarRelPath;

  if (!state.copy) {
    return {
      summary: "The conflict copy is no longer in the project folder, so nothing is left to choose.",
      choices: [{ label: "Dismiss", keep: "original" }],
    };
  }

  if (originalHash === state.copy.hash) {
    return {
      summary: "Both versions are the same by now, so nothing is left to choose.",
      choices: [{ label: "Dismiss", keep: "original" }],
    };
  }

  if (originalHash === null) {
    if (conflict.sidecarHolds === "local" && conflict.originalMissing) {
      return {
        summary:
          "The server deleted this file after you edited it here. Your version is in the conflict copy.",
        choices: [
          { label: "Keep mine", keep: fileToKeep(conflict, "mine") },
          {
            label: "Keep theirs",
            keep: fileToKeep(conflict, "theirs"),
            confirm: {
              message: `Delete your version of "${file}"? The server has no copy of it either.`,
              okLabel: "Delete my version",
            },
          },
        ],
      };
    }
    return {
      summary: "The file itself is gone. Only the conflict copy is left.",
      choices: [
        { label: "Restore from the copy", keep: "copy" },
        {
          label: "Delete the copy",
          keep: "original",
          confirm: {
            message: `Delete "${copy}"? "${file}" no longer exists, so this is the last version in the project.`,
            okLabel: "Delete the copy",
          },
        },
      ],
    };
  }

  if (conflict.sidecarHolds === "remote") {
    return {
      summary: "Your version is in place. The server's version is in the conflict copy.",
      choices: [
        {
          label: "Keep mine",
          keep: fileToKeep(conflict, "mine"),
          confirm: {
            message: `Delete the server's version in "${copy}"? It is the only saved copy of that version.`,
            okLabel: "Delete their version",
          },
        },
        {
          label: "Keep theirs",
          keep: fileToKeep(conflict, "theirs"),
          confirm: {
            message: `Replace "${file}" with the server's version? Your version will be lost.`,
            okLabel: "Replace my version",
          },
        },
      ],
    };
  }

  if (conflict.sidecarHolds === "local" && originalHash === conflict.originalHash) {
    return {
      summary: "The server's version is in place. Your version is in the conflict copy.",
      choices: [
        {
          label: "Keep mine",
          keep: fileToKeep(conflict, "mine"),
          confirm: {
            message: `Replace "${file}" with your version? The server's version will be replaced here and on the server.`,
            okLabel: "Use my version",
          },
        },
        {
          label: "Keep theirs",
          keep: fileToKeep(conflict, "theirs"),
          confirm: {
            message: `Delete your version in "${copy}"? It is the only saved copy of your edits.`,
            okLabel: "Delete my version",
          },
        },
      ],
    };
  }

  return {
    summary:
      conflict.sidecarHolds === "local"
        ? "The file was edited after this conflict was found. Your earlier version is in the conflict copy."
        : "Typeward cannot tell which version came from the server. Compare the two files before you choose.",
    choices: [
      {
        label: "Keep current file",
        keep: "original",
        confirm: {
          message: `Delete "${copy}"? The version in it will be lost.`,
          okLabel: "Delete the copy",
        },
      },
      {
        label: "Use conflict copy",
        keep: "copy",
        confirm: {
          message: `Replace "${file}" with the conflict copy? The current content of "${file}" will be lost.`,
          okLabel: "Replace the file",
        },
      },
    ],
  };
}

/** The text of a file, or null when its bytes are not text (an image, a PDF). */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}
