//! Hunspell dictionaries: the ones on this device, the ones on offer, and how
//! one gets from the internet or a folder into the app's own.
//!
//! Each lives in `<app data>/dictionaries/<tag>/` as `<tag>.aff`, `<tag>.dic` and
//! `info.json`, in the encoding it came in. A folder is filled out of sight and
//! moved into place once the dictionary has been loaded successfully, so whatever
//! is in there works.

use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use spellbook::ParseDictionaryErrorSource;

use super::languages;
use crate::fs_ops::{self, StagedDir};
use crate::integrations::http::{OutboundRedirect, outbound_client_builder};

/// The collection LibreOffice ships, at the commit the sizes and checksums below
/// were taken from.
const COLLECTION: &str = "https://raw.githubusercontent.com/LibreOffice/dictionaries/79195b017e6d70151337856c59e7d13d311d6630";

struct RemoteFile {
    size: u64,
    sha256: &'static str,
}

struct Offer {
    tag: &'static str,
    /// Path in the collection, without the extension.
    path: &'static str,
    license: &'static str,
    aff: RemoteFile,
    dic: RemoteFile,
}

const fn offer(
    tag: &'static str,
    path: &'static str,
    license: &'static str,
    aff: (u64, &'static str),
    dic: (u64, &'static str),
) -> Offer {
    Offer {
        tag,
        path,
        license,
        aff: RemoteFile {
            size: aff.0,
            sha256: aff.1,
        },
        dic: RemoteFile {
            size: dic.0,
            sha256: dic.1,
        },
    }
}

const CATALOG: &[Offer] = &[
    offer(
        "cs",
        "cs_CZ/cs_CZ",
        "GPL",
        (
            111_575,
            "7ecb20620ecd46ebd9c36f3f33e69dd4eda385cba5b2bb4e6bc396d910e297f7",
        ),
        (
            3_656_362,
            "d8e8c88c006fdae72dac8c85df11b0c99a773e05a4ab0fcbe92244876668ca74",
        ),
    ),
    offer(
        "sk",
        "sk_SK/sk_SK",
        "GPL 2, LGPL 2.1 or MPL 1.1",
        (
            225_271,
            "af67bbe8ea9dea74968ec01acd266b3f74177ca087ee6eb7898c576e0aef7a3d",
        ),
        (
            3_362_212,
            "3e3dbd5c6af8431a3a47652c69692f3f86d0cd82deb4418e49a057a33ef56063",
        ),
    ),
    offer(
        "de",
        "de/de_DE_frami",
        "GPL 2 or 3",
        (
            19_067,
            "646bf3333ac69c23e9d794533ee5241d6f755c359e8fe10a648f87613743d594",
        ),
        (
            4_356_903,
            "4ca3c958b0e5545910999bc246f668840bf8ede3df8e5e6790d05edd5a586c38",
        ),
    ),
    offer(
        "pl",
        "pl_PL/pl_PL",
        "GPL, LGPL, MPL, Apache 2.0 or CC SA 1.0",
        (
            257_542,
            "82973651651aa930335c865b339b98db376ca3dbf3a661b70b9eeb71fdf41dca",
        ),
        (
            5_252_096,
            "c0848440599eb88e5aca500418d5f389e562ec2c157b63dbe39d354658ffba49",
        ),
    ),
    offer(
        "fr",
        "fr_FR/dictionaries/fr",
        "MPL 2.0",
        (
            199_870,
            "c176610cd5dc4846806a65ddd029f422d87978bf58f224aa44222662a16a2de5",
        ),
        (
            1_236_490,
            "b78a868e31dd6e373b6c3217969afb898a9acde828a5e7ef97308da42218c88c",
        ),
    ),
    offer(
        "es",
        "es/es_ES",
        "GPL 3, LGPL 3 or MPL 1.1",
        (
            169_202,
            "e73a9bf8e1383f4986a5dc9e2fbed49371c0c61f511c626d15586bd433c1cad9",
        ),
        (
            715_989,
            "6975dddec3d5d2c676069537bc67b4b5f786c65c5d4cf6703a82acf779ac9ec1",
        ),
    ),
    offer(
        "it",
        "it_IT/it_IT",
        "GPL 3",
        (
            70_054,
            "951afaa19272f13555b8823e8bcf9ccf78f8fe1a07835bdfb912ab3e4d537c2b",
        ),
        (
            1_295_083,
            "bae1e3501dcd2a923669592493b3fde6c02aae7c7aab83bf5e5b49077e73dd64",
        ),
    ),
    offer(
        "pt-PT",
        "pt_PT/pt_PT",
        "GPL 2, LGPL 2.1 or MPL 1.1",
        (
            95_089,
            "975a209fcc892cb382fa5f34a28c391a39668661ce373ae071287809c5fcae24",
        ),
        (
            1_485_977,
            "e29ba2d7aa8a2ad43e9cb46ac6473064b661545c87002aea90e18899d98d3cc9",
        ),
    ),
    offer(
        "pt-BR",
        "pt_BR/pt_BR",
        "LGPL 3 and MPL",
        (
            979_792,
            "21d8ad2a769a60e17e2b5ea4ef11d4d593a58b9e2a82d642ef82d6a4c5523865",
        ),
        (
            4_477_695,
            "a38bfb26b68ece2834e79fe83e48d5792652970ace12db89d1b9674bf9933183",
        ),
    ),
    offer(
        "nl",
        "nl_NL/nl_NL",
        "BSD or CC BY 3.0",
        (
            46_557,
            "f0233d4f721f4661cf5f4d05ed2739549322bf3b6b66764b55a38257e1e16e6f",
        ),
        (
            2_488_246,
            "bc28af45307700a9927ad5719184da44dfd7eed4f707b8c1477f6d8a21b586a6",
        ),
    ),
    offer(
        "sv",
        "sv_SE/dictionaries/sv_SE",
        "LGPL 3",
        (
            18_582,
            "97fc1a3cd998f62ba48366ac13398b919a17e991cb69115fa60bb861093406b9",
        ),
        (
            3_938_932,
            "bd44b19cd8c061fb1d2504dc676adc3a68d41a866c99d10c8163fc396049fcad",
        ),
    ),
    offer(
        "da",
        "da_DK/da_DK",
        "GPL 2, LGPL 2.1 or MPL 1.1",
        (
            82_864,
            "ee4fe193d19b72aa64bc0d2b9bcdf44ee44f11d9b4e7dcf6da36fd0e91528561",
        ),
        (
            3_894_244,
            "298aabeca362ee2c71836c5c7748d22080a460bd7193e6fbd2471f27a70d0fd3",
        ),
    ),
    offer(
        "nb",
        "no/nb_NO",
        "CC BY 4.0, CLARIN PUB+BY and GPL 2",
        (
            17_382,
            "b9e828538222b3580d8adb4660d5bae9bc1fbe42e7c21fd3e01970efed96b4f8",
        ),
        (
            9_336_265,
            "aadaf9ea6b437b4edada54a2084e1c8dc00029addc6dfb4e15637f8e798dacc1",
        ),
    ),
    offer(
        "uk",
        "uk_UA/uk_UA",
        "MPL 1.1",
        (
            211_759,
            "2219dd15e9802adebc45722c60943b1472640260491af38dd3e43b07e75585e6",
        ),
        (
            8_919_324,
            "2e5a9e67be63bdb089b3459addb5d71113319d13768e277bcae20f3cc1ad5a93",
        ),
    ),
    offer(
        "hu",
        "hu_HU/hu_HU",
        "MPL 2.0 or LGPL 3",
        (
            2_316_267,
            "f3a2748dd535cfde2142ab17d0f7f8e4787b03fb25a60829c69ac8d493db4802",
        ),
        (
            1_786_144,
            "97293d670ad4a3b8e7eebef7e25c6e8e939b914c64b6b4672b2bf416b768f990",
        ),
    ),
    offer(
        "en-GB",
        "en/en_GB",
        "LGPL",
        (
            44_158,
            "0fd6ed120ef28957847d98ba5149b117e27116cf81b5aa36208453f6755a36fd",
        ),
        (
            1_230_571,
            "04e90f34f5263bf26780e9c4a442e9ad16584e227af49ddd1b3b21b01df5b29c",
        ),
    ),
    offer(
        "en-US",
        "en/en_US",
        "BSD (SCOWL)",
        (
            3_205,
            "e746c882dd6f303c2c46e7452804b9201115a6942cfeb15f18f8edf774d2e24e",
        ),
        (
            551_762,
            "f0b1a234bd178bdd01875b2a392a9647f888b8fe879f79c52aae62c2759b3647",
        ),
    ),
];

/// More than any real dictionary has. The largest on offer is 9 MB.
const MAX_AFF_BYTES: u64 = 8 * 1024 * 1024;
const MAX_DIC_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
struct Info {
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    license: Option<String>,
    source: String,
}

/// A dictionary as the settings list it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictionaryEntry {
    pub id: String,
    pub name: String,
    pub license: Option<String>,
    pub source: String,
    /// Bytes on disk, or to download.
    pub size: u64,
    pub installed: bool,
}

/// A dictionary in memory.
pub struct Loaded {
    pub dictionary: spellbook::Dictionary,
    /// The writing systems it has words in.
    pub scripts: HashSet<u32>,
}

fn aff_path(dir: &Path, tag: &str) -> PathBuf {
    dir.join(tag).join(format!("{tag}.aff"))
}

fn dic_path(dir: &Path, tag: &str) -> PathBuf {
    dir.join(tag).join(format!("{tag}.dic"))
}

/// Tags of the dictionaries on this device, in alphabetical order.
pub fn installed(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut tags: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|tag| {
            languages::is_valid_tag(tag)
                && aff_path(dir, tag).is_file()
                && dic_path(dir, tag).is_file()
        })
        .collect();
    tags.sort();
    tags
}

/// Everything installed, and everything on offer that is not, by name.
pub fn list(dir: &Path) -> Vec<DictionaryEntry> {
    let mut entries: Vec<DictionaryEntry> = installed(dir)
        .into_iter()
        .map(|tag| {
            let info: Option<Info> = std::fs::read(dir.join(&tag).join("info.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok());
            let size = |path: PathBuf| std::fs::metadata(path).map_or(0, |m| m.len());
            DictionaryEntry {
                name: languages::name(&tag).to_string(),
                license: info.as_ref().and_then(|i| i.license.clone()),
                source: info.map(|i| i.source).unwrap_or_default(),
                size: size(aff_path(dir, &tag)) + size(dic_path(dir, &tag)),
                installed: true,
                id: tag,
            }
        })
        .collect();
    for offer in CATALOG {
        if !entries.iter().any(|e| e.id == offer.tag) {
            entries.push(DictionaryEntry {
                id: offer.tag.to_string(),
                name: languages::name(offer.tag).to_string(),
                license: Some(offer.license.to_string()),
                source: "LibreOffice".to_string(),
                size: offer.aff.size + offer.dic.size,
                installed: false,
            });
        }
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    entries
}

/// Which dictionaries can judge text in `language`.
pub fn serving(installed: &[String], language: &str) -> Vec<String> {
    installed
        .iter()
        .filter(|tag| languages::serves(tag, language))
        .cloned()
        .collect()
}

pub fn remove(dir: &Path, tag: &str) -> Result<(), String> {
    if !languages::is_valid_tag(tag) {
        return Err(format!("{tag} is not a dictionary"));
    }
    match std::fs::remove_dir_all(dir.join(tag)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("could not remove the dictionary: {e}"))
        }
        _ => Ok(()),
    }
}

pub fn load(dir: &Path, tag: &str) -> Result<Loaded, String> {
    if !languages::is_valid_tag(tag) {
        return Err(format!("{tag} is not a dictionary"));
    }
    let aff = read_bounded(&aff_path(dir, tag), MAX_AFF_BYTES)?;
    let dic = read_bounded(&dic_path(dir, tag), MAX_DIC_BYTES)?;
    parse(&aff, &dic)
}

fn read_bounded(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let failed = |e| format!("could not read {name}: {e}");
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(failed)?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(failed)?;
    if bytes.len() as u64 > limit {
        return Err(format!("{name} is too large to be a dictionary"));
    }
    Ok(bytes)
}

/// The encoding both files are in, from the `SET` line of the first one.
fn encoding(aff: &[u8]) -> Result<&'static encoding_rs::Encoding, String> {
    let label = aff
        .split(|b| *b == b'\n')
        .map(|line| line.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(line))
        .find_map(|line| line.strip_prefix(b"SET"))
        .map(|rest| String::from_utf8_lossy(rest).trim().to_ascii_lowercase());
    // Hunspell's names are close to the ones browsers know.
    let label = match label.as_deref() {
        None => "iso-8859-1".to_string(),
        Some(l) if l.starts_with("iso8859") => l.replacen("iso8859", "iso-8859", 1),
        Some(l) if l.starts_with("microsoft-cp") => l.replacen("microsoft-cp", "windows-", 1),
        Some(l) => l.to_string(),
    };
    encoding_rs::Encoding::for_label(label.as_bytes())
        .ok_or_else(|| format!("the encoding {label} is not supported"))
}

fn parse(aff: &[u8], dic: &[u8]) -> Result<Loaded, String> {
    let encoding = encoding(aff)?;
    let aff = encoding.decode(aff).0;
    let mut dic = encoding.decode(dic).0.into_owned();
    // The parser gives up on a line it cannot read, where Hunspell goes on
    // without it. A few such lines are common, a file full of them is something
    // else than a dictionary.
    for _ in 0..50 {
        let error = match spellbook::Dictionary::new(&aff, &dic) {
            Ok(dictionary) => {
                return Ok(Loaded {
                    dictionary,
                    scripts: scripts(&dic),
                });
            }
            Err(e) => e,
        };
        let line = match (&error.source, error.line_number) {
            (ParseDictionaryErrorSource::Dic, Some(line)) if line > 1 => line,
            _ => return Err(format!("this is not a Hunspell dictionary: {error}")),
        };
        let start = dic
            .split_inclusive('\n')
            .take(line - 1)
            .map(str::len)
            .sum::<usize>();
        let end = dic[start..].find('\n').map_or(dic.len(), |n| start + n + 1);
        if start >= end {
            return Err(format!("this is not a Hunspell dictionary: {error}"));
        }
        dic.replace_range(start..end, "");
    }
    Err("this is not a Hunspell dictionary: too many of its lines cannot be read".to_string())
}

/// The writing system of a letter. Coarse on purpose: it only has to tell apart
/// the ones a dictionary has words in from all others.
pub fn script(letter: char) -> u32 {
    match letter as u32 {
        0..=0x24F | 0x1E00..=0x1EFF => 0,
        0x370..=0x3FF | 0x1F00..=0x1FFF => 1,
        0x400..=0x52F => 2,
        code => 10 + (code >> 7),
    }
}

fn scripts(dic: &str) -> HashSet<u32> {
    dic.lines()
        .skip(1)
        .step_by(97)
        .filter_map(|line| line.chars().next())
        .filter(|c| c.is_alphabetic())
        .map(script)
        .collect()
}

/// Put a dictionary in place, instead of the one with the same tag if there is
/// one. Nothing changes when it cannot be loaded.
fn install(dir: &Path, tag: &str, aff: &[u8], dic: &[u8], info: &Info) -> Result<(), String> {
    if !languages::is_valid_tag(tag) {
        return Err(format!("{tag} is not a language code"));
    }
    parse(aff, dic)?;
    let failed = |e: std::io::Error| format!("could not save the dictionary: {e}");
    let staged = StagedDir::new(dir).map_err(failed)?;
    let content = staged.path().join("new");
    std::fs::create_dir(&content).map_err(failed)?;
    fs_ops::atomic_write(&content.join(format!("{tag}.aff")), aff).map_err(failed)?;
    fs_ops::atomic_write(&content.join(format!("{tag}.dic")), dic).map_err(failed)?;
    let info = serde_json::to_vec_pretty(info).map_err(|e| e.to_string())?;
    fs_ops::atomic_write(&content.join("info.json"), &info).map_err(failed)?;

    let target = dir.join(tag);
    let previous = staged.path().join("old");
    let replaces = target.symlink_metadata().is_ok();
    if replaces {
        std::fs::rename(&target, &previous).map_err(failed)?;
    }
    staged.publish(&content, &target).map_err(|e| {
        if replaces {
            let _ = std::fs::rename(&previous, &target);
        }
        failed(e)
    })
}

/// Import a dictionary from the user's disk. `picked` is either of its two files,
/// the other one lies next to it under the same name. Returns the tag.
pub fn import(dir: &Path, picked: &Path) -> Result<String, String> {
    let stem = picked
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let tag = languages::parse_tag(stem)
        .filter(|tag| languages::is_known(tag) || languages::base(tag).len() == 2)
        .ok_or_else(|| {
            format!(
                "the file name has to start with a language code, such as cs_CZ.dic, but it is \
                 called {stem}. Rename both files and import them again."
            )
        })?;
    let read = |extension: &str, limit: u64| {
        let path = picked.with_extension(extension);
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => read_bounded(&path, limit),
            Ok(_) => Err(format!("{name} is not a regular file")),
            Err(_) => Err(format!(
                "a dictionary has two files, and {name} is missing in the same folder"
            )),
        }
    };
    let aff = read("aff", MAX_AFF_BYTES)?;
    let dic = read("dic", MAX_DIC_BYTES)?;
    let info = Info {
        name: languages::name(&tag).to_string(),
        license: None,
        source: format!("{stem}.dic"),
    };
    install(dir, &tag, &aff, &dic, &info)?;
    Ok(tag)
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            outbound_client_builder(OutboundRedirect::None)
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(180))
                .https_only(true)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Download exactly the file the catalog describes.
async fn fetch(url: &str, expected: &RemoteFile) -> Result<Vec<u8>, String> {
    let unreachable = |_| {
        "could not download the dictionary. Check the internet connection and try again."
            .to_string()
    };
    let mut response = client()?.get(url).send().await.map_err(unreachable)?;
    if !response.status().is_success() {
        return Err(format!(
            "could not download the dictionary: the server answered {}",
            response.status().as_u16()
        ));
    }
    let mut body: Vec<u8> = Vec::with_capacity(expected.size as usize);
    while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
        if (body.len() + chunk.len()) as u64 > expected.size {
            return Err(CHANGED.to_string());
        }
        body.extend_from_slice(&chunk);
    }
    verify(&body, expected)?;
    Ok(body)
}

const CHANGED: &str = "the downloaded dictionary is not the expected one, so it was not installed";

fn verify(body: &[u8], expected: &RemoteFile) -> Result<(), String> {
    let digest: String = Sha256::digest(body)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if body.len() as u64 == expected.size && digest == expected.sha256 {
        Ok(())
    } else {
        Err(CHANGED.to_string())
    }
}

pub async fn download(dir: PathBuf, tag: &str) -> Result<(), String> {
    let offer = CATALOG
        .iter()
        .find(|o| o.tag == tag)
        .ok_or_else(|| format!("there is no dictionary for {tag} to download"))?;
    let aff = fetch(&format!("{COLLECTION}/{}.aff", offer.path), &offer.aff).await?;
    let dic = fetch(&format!("{COLLECTION}/{}.dic", offer.path), &offer.dic).await?;
    let info = Info {
        name: languages::name(offer.tag).to_string(),
        license: Some(offer.license.to_string()),
        source: format!("{COLLECTION}/{}.dic", offer.path),
    };
    tokio::task::spawn_blocking(move || install(&dir, offer.tag, &aff, &dic, &info))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub const CZECH_AFF: &str = "SET UTF-8\nTRY aeiou\nSFX A Y 2\nSFX A 0 y .\nSFX A 0 u .\n";
    pub const CZECH_DIC: &str =
        "14\nslovo\nvěta\nje\ndobrá\npráce\nčeská\ntext/A\nPraha\nli\nbude\nkniha\nčeský\nv\no\n";

    pub fn scratch(name: &str) -> PathBuf {
        let dir =
            crate::test_files::root().join(format!("typeward-dic-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A folder of dictionaries with a small Czech one.
    pub fn with_czech(name: &str) -> PathBuf {
        let dir = scratch(name);
        install_test(&dir, "cs", CZECH_AFF, CZECH_DIC);
        dir
    }

    pub fn install_test(dir: &Path, tag: &str, aff: &str, dic: &str) {
        let info = Info {
            name: tag.into(),
            license: None,
            source: "test".into(),
        };
        install(dir, tag, aff.as_bytes(), dic.as_bytes(), &info).unwrap();
    }

    #[test]
    fn a_dictionary_in_a_legacy_encoding_is_read_right() {
        // "háček" in ISO 8859-2, where č is 0xE8.
        let loaded = parse(b"SET ISO8859-2\n", b"1\nh\xE1\xE8ek\n").unwrap();
        assert!(loaded.dictionary.check("háček"));
        // Without a SET line it is Latin-1.
        let loaded = parse(b"", b"1\ncaf\xE9\n").unwrap();
        assert!(loaded.dictionary.check("café"));
        let loaded = parse(b"\xEF\xBB\xBFSET UTF-8\n", "1\nkůň\n".as_bytes()).unwrap();
        assert!(loaded.dictionary.check("kůň"));
        assert!(parse(b"SET KLINGON-1\n", b"1\na\n").is_err());
    }

    #[test]
    fn one_unreadable_line_does_not_cost_the_whole_dictionary() {
        // The Danish one has such a line. With numeric flags, a letter after the
        // slash is an error.
        let aff = "SET UTF-8\nFLAG num\nSFX 1 Y 1\nSFX 1 0 s .\n";
        let loaded = parse(aff.as_bytes(), b"3\nhund/1\nA/S\nkat\n").unwrap();
        assert!(loaded.dictionary.check("hunds"));
        assert!(loaded.dictionary.check("kat"));
    }

    #[test]
    fn imports_a_pair_by_either_file() {
        let dir = scratch("import");
        let from = scratch("import-from");
        std::fs::write(from.join("cs_CZ.aff"), CZECH_AFF).unwrap();
        std::fs::write(from.join("cs_CZ.dic"), CZECH_DIC).unwrap();

        for picked in ["cs_CZ.aff", "cs_CZ.dic"] {
            assert_eq!(import(&dir, &from.join(picked)).unwrap(), "cs-CZ");
        }
        assert_eq!(installed(&dir), ["cs-CZ"]);
        let loaded = load(&dir, "cs-CZ").unwrap();
        assert!(loaded.dictionary.check("textu"));
        let entry = &list(&dir)
            .into_iter()
            .find(|e| e.id == "cs-CZ")
            .expect("listed");
        assert!(entry.installed);
        assert_eq!(entry.name, "Czech");

        remove(&dir, "cs-CZ").unwrap();
        assert!(installed(&dir).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::remove_dir_all(&from).unwrap();
    }

    #[test]
    fn a_bad_import_says_why_and_keeps_the_dictionary_there_is() {
        let dir = with_czech("bad");
        let from = scratch("bad-from");
        let pair = |name: &str, aff: &str, dic: &str| {
            std::fs::write(from.join(format!("{name}.aff")), aff).unwrap();
            std::fs::write(from.join(format!("{name}.dic")), dic).unwrap();
            import(&dir, &from.join(format!("{name}.dic")))
        };
        assert!(
            pair("cs", "SFX A Y nonsense\n", "1\nx\n")
                .unwrap_err()
                .contains("not a Hunspell dictionary")
        );
        assert!(load(&dir, "cs").unwrap().dictionary.check("kniha"));

        assert!(
            pair("index", CZECH_AFF, CZECH_DIC)
                .unwrap_err()
                .contains("language code")
        );
        std::fs::write(from.join("pl.dic"), CZECH_DIC).unwrap();
        assert!(
            import(&dir, &from.join("pl.dic"))
                .unwrap_err()
                .contains("pl.aff is missing")
        );
        std::fs::create_dir(from.join("pl.aff")).unwrap();
        assert!(import(&dir, &from.join("pl.dic")).is_err());

        assert_eq!(installed(&dir), ["cs"]);
        // Nothing half-done stays behind either.
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::remove_dir_all(&from).unwrap();
    }

    #[test]
    fn a_file_too_large_for_a_dictionary_is_not_read() {
        let from = scratch("large");
        let file = std::fs::File::create(from.join("cs.dic")).unwrap();
        file.set_len(MAX_DIC_BYTES + 1).unwrap();
        std::fs::write(from.join("cs.aff"), CZECH_AFF).unwrap();
        assert!(
            import(&from.join("out"), &from.join("cs.dic"))
                .unwrap_err()
                .contains("too large")
        );
        std::fs::remove_dir_all(&from).unwrap();
    }

    #[test]
    fn a_file_other_than_the_one_in_the_catalog_is_refused() {
        let expected = RemoteFile {
            size: 3,
            // SHA-256 of "abc".
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        assert!(verify(b"abc", &expected).is_ok());
        assert!(verify(b"abd", &expected).is_err());
        assert!(verify(b"abcd", &expected).is_err());
    }

    #[test]
    fn the_catalog_is_well_formed() {
        for offer in CATALOG {
            assert!(languages::is_valid_tag(offer.tag), "{}", offer.tag);
            assert_ne!(languages::name(offer.tag), offer.tag, "no name");
            for file in [&offer.aff, &offer.dic] {
                assert_eq!(file.sha256.len(), 64, "{}", offer.tag);
            }
            assert!(offer.aff.size <= MAX_AFF_BYTES && offer.dic.size <= MAX_DIC_BYTES);
            assert!(!offer.license.is_empty());
        }
    }
}
