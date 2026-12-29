//! Reads the `.synctex.gz` that the engines write next to the PDF, for a
//! computer without a TeX installation and for tablets.
//!
//! The file lists, page by page, every box and most of what is inside it with
//! the source line it came from. Boxes carry the line where their paragraph
//! ends, so the words inside decide which line is where.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::time::{Duration, Instant};

use super::ForwardLocation;

/// Limits for a file that came with a downloaded project, where a small archive
/// can expand to anything. A document of 250 pages takes 10 MB, with seven
/// thousand records on a page and lines of less than a hundred characters.
const MAX_UNPACKED_BYTES: u64 = 256 * 1024 * 1024;
const MAX_LINE_BYTES: u64 = 16 * 1024;
const MAX_HELD: usize = 500_000;
/// Boxes inside boxes. TeX itself gives up long before.
const MAX_DEPTH: usize = 10_000;
const MAX_NAME_BYTES: usize = 4 * 1024;
const MAX_NAMES_BYTES: usize = 8 * 1024 * 1024;
/// Nobody waits longer for a jump, and nothing else ends the thread.
const MAX_TIME: Duration = Duration::from_secs(20);
/// Files of the project that may be behind one page. Each costs a look at the
/// disk.
const MAX_LOOKUPS: usize = 2_000;
/// TeX's scaled points in one PDF point.
const SCALED_PER_POINT: f64 = 65_781.76;

/// One record: a box when `size` is there, otherwise a point between two boxes.
#[derive(Debug, Clone, Copy)]
struct Record {
    tag: u32,
    line: u32,
    x: f64,
    y: f64,
    /// Width, height above and depth below the baseline.
    size: Option<(f64, f64, f64)>,
}

impl Record {
    fn contains(&self, x: f64, y: f64) -> bool {
        self.size.is_some_and(|(width, height, depth)| {
            (self.x..=self.x + width).contains(&x)
                && (self.y - height..=self.y + depth).contains(&y)
        })
    }

    fn area(&self) -> f64 {
        self.size.map_or(0.0, |(w, h, d)| w * (h + d))
    }
}

/// Calls `visit` with the page, the horizontal box around it, and the record,
/// for everything that is printed directly on a page. Returns the inputs that
/// are in the project, or `None` when the file takes too long.
fn read(
    path: &Path,
    roots: &Roots,
    mut visit: impl FnMut(u32, Option<&Record>, &Record),
) -> std::io::Result<Option<HashMap<u32, String>>> {
    let started = Instant::now();
    let mut inputs = HashMap::new();
    let mut names_bytes = 0;
    let file = flate2::read::GzDecoder::new(File::open(path)?).take(MAX_UNPACKED_BYTES);
    let mut reader = BufReader::with_capacity(1 << 16, file);
    let (mut unit, mut magnification, mut left, mut top) = (1.0, 1000.0, 0.0, 0.0);
    let mut page = 0;
    let mut in_form = false;
    // For every open box, the horizontal one that its contents are in.
    let mut boxes: Vec<Option<Record>> = Vec::new();
    let mut last_y = 0.0;
    let mut raw = Vec::new();
    for count in 0_u32.. {
        raw.clear();
        let mut start = reader.by_ref().take(MAX_LINE_BYTES);
        if start.read_until(b'\n', &mut raw)? == 0 {
            break;
        }
        if count % 1024 == 0 && started.elapsed() > MAX_TIME {
            return Ok(None);
        }
        let line = String::from_utf8_lossy(&raw);
        let line = line.trim_end();
        let number = |text: &str| text.trim().parse::<f64>().unwrap_or(0.0);
        let Some(kind) = line.chars().next().filter(char::is_ascii) else {
            continue;
        };
        let rest = &line[1..];
        match kind {
            'I' => {
                if let Some((tag, name)) = line
                    .strip_prefix("Input:")
                    .and_then(|input| input.split_once(':'))
                    && name.len() <= MAX_NAME_BYTES
                    && let Ok(tag) = tag.parse()
                    && let Some(name) = roots.inside(name)
                    && names_bytes < MAX_NAMES_BYTES
                {
                    // With what the map needs for an entry.
                    names_bytes += name.len() + 64;
                    inputs.insert(tag, name);
                }
            }
            'U' | 'M' | 'X' | 'Y' => {
                let value = line.split_once(':').map_or(0.0, |(_, v)| number(v));
                match kind {
                    'U' => unit = value,
                    'M' => magnification = value,
                    'X' => left = value,
                    _ => top = value,
                }
            }
            '{' => {
                page = rest.parse().unwrap_or(0);
                boxes.clear();
            }
            '}' => page = 0,
            // The contents of a reusable form, at coordinates of their own.
            '<' => in_form = true,
            '>' => in_form = false,
            ']' | ')' => {
                boxes.pop();
            }
            // Rules (`r`) are left out: most of them are the invisible ones that
            // give a table row its height, and they name the wrong line.
            '[' | '(' | 'h' | 'v' | 'x' | 'g' | 'k' | '$' if page > 0 && !in_form => {
                let mut parts = rest.split(':');
                let (Some(source), Some(position)) = (parts.next(), parts.next()) else {
                    continue;
                };
                let mut source = source.split(',').map(|n| n.parse().unwrap_or(0));
                let (tag, line) = (source.next().unwrap_or(0), source.next().unwrap_or(0));
                let scale = unit * magnification / 1000.0 / SCALED_PER_POINT;
                let (x, y) = position.split_once(',').unwrap_or((position, "="));
                // `=` repeats the height of the record before.
                let y = if y == "=" { last_y } else { number(y) };
                last_y = y;
                let size = matches!(kind, '[' | '(' | 'h' | 'v')
                    .then(|| {
                        let mut size = parts.next()?.split(',').map(|n| number(n) * scale);
                        Some((size.next()?, size.next()?, size.next()?))
                    })
                    .flatten();
                let record = Record {
                    tag,
                    line,
                    x: (number(x) + left) * scale,
                    y: (y + top) * scale,
                    size,
                };
                let around = boxes.last().copied().flatten();
                visit(page, around.as_ref(), &record);
                if matches!(kind, '[' | '(') && boxes.len() < MAX_DEPTH {
                    boxes.push(if kind == '(' { Some(record) } else { around });
                }
            }
            _ => {}
        }
    }
    Ok(Some(inputs))
}

/// Where the engine on tablets finds the project.
const TABLET_ROOT: &str = "/project";

/// The names a project folder can have in the file.
pub(super) struct Roots(Vec<String>);

impl Roots {
    pub(super) fn of(folders: &[&Path]) -> Self {
        let plain = |folder: &&Path| {
            let name = folder.to_string_lossy().replace('\\', "/");
            // What `canonicalize` puts in front on Windows.
            name.strip_prefix("//?/").unwrap_or(&name).to_string()
        };
        let mut roots: Vec<String> = folders.iter().map(plain).collect();
        roots.push(TABLET_ROOT.to_string());
        Self(roots)
    }

    /// The path of an input inside the project, or `None` for the file of a
    /// package. Names are only compared and never looked up: one from a
    /// downloaded project could name a server, which Windows would connect to.
    fn inside(&self, name: &str) -> Option<String> {
        let name = name.replace('\\', "/");
        let absolute = name.starts_with('/') || name.as_bytes().get(1) == Some(&b':');
        let mut parts = name.split('/');
        if absolute {
            parts = self.0.iter().find_map(|root| {
                let mut parts = name.split('/');
                root.trim_end_matches('/')
                    .split('/')
                    .all(|part| parts.next().is_some_and(|other| same_name(part, other)))
                    .then_some(parts)
            })?;
        }
        let mut inside = Vec::new();
        for part in parts {
            match part {
                "" | "." => {}
                ".." => {
                    inside.pop()?;
                }
                part => inside.push(part),
            }
        }
        (!inside.is_empty()).then(|| inside.join("/"))
    }
}

/// Where the letter case of a file name makes no difference, the document can
/// spell it in another way than the disk.
fn same_name(a: &str, b: &str) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        a.to_lowercase() == b.to_lowercase()
    } else {
        a == b
    }
}

pub(super) fn forward(
    path: &Path,
    roots: &Roots,
    source: &str,
    line: u32,
) -> std::io::Result<Option<ForwardLocation>> {
    // Per input, because a file read twice gets two numbers, and its name can
    // come after the pages it is on.
    let mut best: HashMap<u32, (u32, bool, ForwardLocation)> = HashMap::new();
    let inputs = read(path, roots, |page, around, record| {
        // The exact line, then the closest one, then words before boxes.
        let rank = (record.line.abs_diff(line), record.size.is_some());
        let better = match best.get(&record.tag) {
            Some((distance, is_box, _)) => rank < (*distance, *is_box),
            None => best.len() < MAX_HELD,
        };
        if record.line == 0 || !better {
            return;
        }
        let around = around.filter(|_| record.size.is_none()).unwrap_or(record);
        let (width, height, depth) = around.size.unwrap_or_default();
        let at = ForwardLocation {
            page,
            x: record.x,
            y: record.y,
            h: around.x,
            v: around.y + depth,
            width,
            height: height + depth,
        };
        best.insert(record.tag, (rank.0, rank.1, at));
    })?;
    let Some(inputs) = inputs else {
        return Ok(None);
    };
    Ok(best
        .into_iter()
        .filter(|(tag, _)| inputs.get(tag).is_some_and(|name| same_name(name, source)))
        .min_by_key(|(tag, (distance, is_box, at))| (*distance, *is_box, at.page, *tag))
        .map(|(_, (_, _, at))| at))
}

pub(super) fn inverse(
    path: &Path,
    roots: &Roots,
    page: u32,
    x: f64,
    y: f64,
    is_source: impl Fn(&str) -> bool,
) -> std::io::Result<Option<(String, u32)>> {
    // Every line of text on the page with the points inside it.
    let mut lines: Vec<(Record, Vec<Record>)> = Vec::new();
    let mut held = 0;
    let inputs = read(path, roots, |at, around, record| {
        let wanted = at == page && record.line > 0 && held < MAX_HELD;
        let Some(around) = around.filter(|_| wanted) else {
            return;
        };
        held += 1;
        let same =
            |other: &Record| (other.x, other.y, other.size) == (around.x, around.y, around.size);
        match lines
            .iter_mut()
            .rev()
            .take(8)
            .find(|(other, _)| same(other))
        {
            Some((_, points)) => points.push(*record),
            None => lines.push((*around, vec![*record])),
        }
    })?;
    let Some(inputs) = inputs else {
        return Ok(None);
    };
    let mut answers: HashMap<&str, bool> = HashMap::new();
    let mut in_source = |point: &Record| {
        let Some(name) = inputs.get(&point.tag) else {
            return false;
        };
        if let Some(answer) = answers.get(name.as_str()) {
            return *answer;
        }
        let answer = answers.len() < MAX_LOOKUPS && is_source(name);
        answers.insert(name, answer);
        answer
    };
    let from_edge = |low: f64, high: f64, at: f64| (low - at).max(at - high).max(0.0);
    let distance = |line: &Record| {
        let (width, height, depth) = line.size.unwrap_or_default();
        // Text further along the same line is closer than the next line.
        from_edge(line.y - height, line.y + depth, y) * 4.0 + from_edge(line.x, line.x + width, x)
    };
    for (line, points) in &mut lines {
        points.retain(&mut in_source);
        // TeX gives the first word of a line the source line where the paragraph
        // ends, like the box around it.
        if points.iter().any(|point| point.line != line.line) {
            let wrong = points.iter().take_while(|point| point.line == line.line);
            points.drain(..wrong.count());
        }
    }
    let hit = lines
        .iter()
        .filter(|(_, points)| !points.is_empty())
        .min_by(|(a, _), (b, _)| {
            (!a.contains(x, y), distance(a), a.area())
                .partial_cmp(&(!b.contains(x, y), distance(b), b.area()))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .and_then(|(_, points)| {
            points.iter().min_by(|a, b| {
                ((a.x - x).abs(), a.size.is_some())
                    .partial_cmp(&((b.x - x).abs(), b.size.is_some()))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
        });
    Ok(hit.and_then(|point| Some((inputs.get(&point.tag)?.clone(), point.line))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;

    /// Two lines of one paragraph that ends on line 9, on page 2, with a word
    /// from line 7 in the second. One unit is one PDF point.
    const SAMPLE: &str = "SyncTeX Version:1
Input:1:/project/./main.tex
Input:2:/texmf-dist/tex/latex/base/article.cls
Input:3:/project/./main.aux
Output:pdf
Magnification:1000
Unit:65782
X Offset:0
Y Offset:0
Content:
{1
[1,3:0,800:600,800,0
(1,3:100,100:400,10,2
x1,3:110,100
)
]
}1
{2
[1,9:0,800:600,800,0
(1,9:100,100:400,10,2
x1,6:110,100
g1,6:150,=
x2,99:160,100
)
(1,9:100,120:400,10,2
x1,9:105,120
r1,3:200,120:1,9,2
x1,6:110,120
x1,7:300,120
x3,1:480,120
)
(1,12:100,300:0,0,0
)
]
}2
Postamble:
Input:4:/project/./chapters/one.tex
";

    fn sample(name: &str, text: &str) -> PathBuf {
        let path = crate::test_files::root().join(format!(
            "typeward-synctex-{name}-{}.synctex.gz",
            std::process::id()
        ));
        let file = File::create(&path).unwrap();
        let mut gz = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        gz.write_all(text.as_bytes()).unwrap();
        gz.finish().unwrap();
        path
    }

    #[test]
    fn a_source_line_leads_to_its_first_word() {
        let path = sample("forward", SAMPLE);
        let at = |line| {
            forward(&path, &Roots::of(&[]), "main.tex", line)
                .unwrap()
                .unwrap()
        };
        let seventh = at(7);
        assert_eq!(seventh.page, 2);
        assert!((seventh.x - 300.0).abs() < 0.01 && (seventh.y - 120.0).abs() < 0.01);
        assert!((seventh.h - 100.0).abs() < 0.01 && (seventh.v - 122.0).abs() < 0.01);
        assert!((seventh.width - 400.0).abs() < 0.01 && (seventh.height - 12.0).abs() < 0.01);
        // A blank line leads to the closest one that printed something.
        assert_eq!(at(4).page, 1);
        assert!((at(6).y - 100.0).abs() < 0.01);
        assert_eq!(
            forward(&path, &Roots::of(&[]), "other.tex", 7).unwrap(),
            None
        );
    }

    #[test]
    fn a_place_in_the_pdf_leads_to_the_nearest_word_of_the_project() {
        let path = sample("inverse", SAMPLE);
        let at = |page, x, y| {
            inverse(&path, &Roots::of(&[]), page, x, y, |rel| rel == "main.tex")
                .unwrap()
                .map(|(_, line)| line)
        };
        assert_eq!(at(2, 295.0, 115.0), Some(7));
        // Closer to a word that has the line of the paragraph's end.
        assert_eq!(at(2, 104.0, 118.0), Some(6));
        // Closer to a rule than to a word.
        assert_eq!(at(2, 200.0, 118.0), Some(6));
        // The words there come from a package and from a generated file.
        assert_eq!(at(2, 160.0, 97.0), Some(6));
        assert_eq!(at(2, 480.0, 118.0), Some(7));
        // Below the text, and on a page that is not there.
        assert_eq!(at(1, 110.0, 700.0), Some(3));
        assert_eq!(at(9, 110.0, 100.0), None);
    }

    #[test]
    fn a_damaged_file_gives_nothing() {
        let long = "(".repeat(3 * MAX_LINE_BYTES as usize);
        let path = sample(
            "damaged",
            &format!("{{1\n(\n(x,y:z\nx1\n[1,2:\né\n)\n)\n{long}\n)\n<1\n"),
        );
        assert_eq!(
            forward(&path, &Roots::of(&[]), "main.tex", 1).unwrap(),
            None
        );
        assert_eq!(
            inverse(&path, &Roots::of(&[]), 1, 0.0, 0.0, |_| true).unwrap(),
            None
        );
    }

    #[test]
    fn a_hostile_file_takes_no_longer_than_its_size() {
        let started = Instant::now();
        let boxes = "[1,1:0,0:1,1,1\n".repeat(300_000);
        let records = "x1,1:0,0\n".repeat(300_000);
        let path = sample("deep", &format!("Input:1:main.tex\n{{1\n{boxes}{records}"));
        assert!(
            forward(&path, &Roots::of(&[]), "main.tex", 1)
                .unwrap()
                .is_some()
        );

        // Every point on the page is from another file.
        let inputs: String = (1..20_000)
            .map(|n| format!("Input:{n}:{n}.tex\n"))
            .collect();
        let points: String = (1..20_000).map(|n| format!("x{n},1:0,0\n")).collect();
        let text = format!("{inputs}{{1\n(1,1:0,0:9,9,9\n{points})\n");
        let path = sample("lookups", &text);
        let asked = std::cell::Cell::new(0);
        let found = inverse(&path, &Roots::of(&[]), 1, 0.0, 0.0, |_| {
            asked.set(asked.get() + 1);
            false
        });
        assert_eq!(found.unwrap(), None);
        assert_eq!(asked.get(), MAX_LOOKUPS);
        assert!(started.elapsed() < MAX_TIME);
    }

    #[test]
    fn names_that_cannot_be_files_of_the_project_are_not_kept() {
        let long = "a".repeat(MAX_NAME_BYTES + 1);
        let path = sample(
            "names",
            &format!("Input:1:{long}\nInput:2:/usr/a.sty\nInput:3:a.tex\n"),
        );
        let inputs = read(&path, &Roots::of(&[]), |_, _, _| {}).unwrap().unwrap();
        assert_eq!(inputs, HashMap::from([(3, "a.tex".to_string())]));
    }

    #[test]
    fn an_input_is_found_under_every_name_of_the_folder() {
        let roots = Roots::of(&[
            Path::new(r"C:\Users\Jana\Má práce"),
            Path::new(r"\\?\D:\real\Má práce"),
            Path::new("/home/jana/thesis/"),
        ]);
        let inside = |name: &str| roots.inside(name);
        let main = Some("main.tex".to_string());
        assert_eq!(inside(r"C:\Users\Jana\Má práce\main.tex"), main);
        assert_eq!(inside("D:/real/Má práce/./main.tex"), main);
        assert_eq!(inside("/home/jana/thesis/chapters/../main.tex"), main);
        assert_eq!(inside("/project/./main.tex"), main);
        assert_eq!(inside("./main.tex"), main);
        assert_eq!(
            inside(r"C:\Users\Jana\Má práce\chapters/one.tex").as_deref(),
            Some("chapters/one.tex")
        );
        let other_case = inside(r"c:\users\jana\MÁ PRÁCE\main.tex");
        assert_eq!(
            other_case.is_some(),
            cfg!(any(windows, target_os = "macos"))
        );
    }

    #[test]
    fn an_input_of_a_package_or_another_folder_is_not_in_the_project() {
        let roots = Roots::of(&[Path::new("/home/jana/thesis")]);
        for name in [
            "",
            "/home/jana/thesis",
            "/home/jana/thesis2/main.tex",
            "/home/jana/thesis/../other/main.tex",
            "../other/main.tex",
            "/usr/share/texmf/article.cls",
            r"\\server\share\main.tex",
            r"C:\home\jana\thesis\main.tex",
        ] {
            assert_eq!(roots.inside(name), None, "{name}");
        }
    }
}
