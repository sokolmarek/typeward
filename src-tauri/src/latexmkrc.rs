//! Which latexmk configuration files a compile may load.
//!
//! A `latexmkrc` is a Perl program that latexmk runs before it does anything
//! else, so one that arrives inside a project is somebody else's code. Only the
//! files on the user's own machine load by default; a project's own rc needs a
//! `trust::TrustKind::Latexmkrc` grant.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::project::Project;

const RC_NAMES: &[&str] = &[".latexmkrc", "latexmkrc"];

/// latexmk's own list for the machine-wide file, in its order.
#[cfg(windows)]
const SYSTEM_RC_FILES: &[&str] = &["C:/latexmk/LatexMk", "C:/latexmk/latexmkrc"];
#[cfg(not(windows))]
const SYSTEM_RC_FILES: &[&str] = &[
    "/etc/LatexMk",
    "/opt/local/share/latexmk/LatexMk",
    "/usr/local/share/latexmk/LatexMk",
    "/usr/local/lib/latexmk/LatexMk",
    "/etc/latexmkrc",
    "/opt/local/share/latexmk/latexmkrc",
    "/usr/local/share/latexmk/latexmkrc",
    "/usr/local/lib/latexmk/latexmkrc",
];

/// The rc files a project carries, as `/`-separated project-relative paths: in
/// the project root, where latexmk runs and looks, then beside a nested root
/// file. Names match in any case, because the file systems on Windows and macOS
/// do.
pub fn project_rc_files(root: &Path, root_file: &str) -> Vec<String> {
    let mut found = rc_files_in(root, "");
    let root_file = root_file.replace('\\', "/");
    if let Some((dir, _)) = root_file.rsplit_once('/') {
        found.extend(rc_files_in(&root.join(dir), &format!("{dir}/")));
    }
    found
}

/// Far above any real configuration file.
const MAX_RC_BYTES: u64 = 1024 * 1024;

/// Identifies the rc files as they are now, so that an approval covers the code
/// the user could read when giving it and not what a pull or a sync puts there
/// later. `None` when there is nothing to approve or a file cannot be read.
pub fn fingerprint(root: &Path, root_file: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;

    let files = project_rc_files(root, root_file);
    if files.is_empty() {
        return None;
    }
    let mut all = Sha256::new();
    for rel in files {
        let path = root.join(&rel);
        if !path.is_file() {
            return None;
        }
        let mut bytes = Vec::new();
        std::fs::File::open(&path)
            .ok()?
            .take(MAX_RC_BYTES + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() as u64 > MAX_RC_BYTES {
            return None;
        }
        all.update(rel.as_bytes());
        all.update([0]);
        all.update(Sha256::digest(&bytes));
    }
    Some(crate::history::hex_digest(&all.finalize()))
}

fn rc_files_in(dir: &Path, prefix: &str) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| RC_NAMES.iter().any(|rc| name.eq_ignore_ascii_case(rc)))
        .collect();
    // The dotfile sorts first, which is also the one latexmk prefers.
    names.sort();
    names.into_iter().map(|n| format!("{prefix}{n}")).collect()
}

/// The rc files the open project carries, so the build menu can offer to allow
/// them. Empty for the usual project without one.
#[tauri::command]
pub async fn list_project_latexmkrc(project: Project) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || {
        let (root, root_file) = crate::commands::checked_project_root_and_file(&project)?;
        Ok(project_rc_files(&root, &root_file))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The latexmk arguments that decide which rc files load. They go first on the
/// command line, so that the engine and flags chosen in Typeward still win over
/// whatever an rc file sets.
///
/// Without a grant this is always `-norc`, whether or not an rc file was found:
/// the check for one must not be what stands between a project and running code.
/// `-norc` also drops the user's own files, so those are named explicitly.
///
/// `shell_guard` comes last, so that it also covers what the others define.
pub fn rc_args(root: &Path, root_file: &str, granted: bool, shell_guard: &Path) -> Vec<String> {
    let mut args = if granted {
        // latexmk loads the file in its working directory by itself, but never
        // looks beside a nested root file.
        let found = project_rc_files(root, root_file);
        match found.first() {
            Some(rc) if rc.contains('/') => vec!["-r".into(), rc.clone()],
            _ => Vec::new(),
        }
    } else {
        load_args(&own_rc_files(root, |name| std::env::var_os(name)))
    };
    args.push("-r".into());
    args.push(perl_readable(shell_guard).to_string_lossy().into_owned());
    args
}

/// latexmk hands its command lines to a shell with nothing but double quotes
/// around each file name, and a document chooses some of those names: with a
/// bibliography or an index file called `$(program)`, or a main file named that
/// way, compiling runs the program, shell-escape or not. This wraps the two
/// functions that put names on a command line, so that such a name never gets
/// there.
///
/// A backslash is refused only at the end, where it would escape the quote;
/// Windows paths contain it. A name that starts with a dash is not quoted at
/// all, so only plain options pass.
const SHELL_GUARD: &str = r#"
{
    no warnings 'redefine';
    my $unsafe = sub {
        my ($name) = @_;
        return defined $name && $name =~ /["`\$\r\n]|\\\z/;
    };
    if ( defined &main::kpsewhich ) {
        my $kpsewhich = \&main::kpsewhich;
        *main::kpsewhich = sub {
            my @safe = grep { /^-/ ? /^-[-=\w]+\z/ : !$unsafe->($_) } @_;
            return () unless grep { !/^-/ } @safe;
            return $kpsewhich->(@safe);
        };
    }
    if ( defined &main::Run_subst ) {
        my $run_subst = \&main::Run_subst;
        *main::Run_subst = sub {
            my @names = ( @_[ 3 .. 5 ], $main::texfile_name, $main::root_filename );
            push @names, map { ref $_ ? $$_ : () } $main::Psource, $main::Pdest, $main::Pbase;
            foreach my $name (@names) {
                next unless $unsafe->($name);
                warn "Typeward: a command was not run, because a shell would treat part of this file name as code: $name\n";
                return 256;
            }
            return $run_subst->(@_);
        };
    }
}
1;
"#;

/// Write the guard into the app-data folder and return its path.
pub fn shell_guard(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    write_shell_guard(&dir)
}

pub(crate) fn write_shell_guard(dir: &Path) -> Result<PathBuf, String> {
    write_perl(&dir.join("latexmk-shell-guard.pl"), SHELL_GUARD)
}

/// Rewritten only when it differs: a latexmk that is still running may have the
/// file open, which blocks replacing it on Windows. The path is the one latexmk
/// finds it under. One that cannot be told is an error: latexmk goes on without the
/// file that `LATEXMKRCSYS` names when it does not find it.
fn write_perl(path: &Path, code: &str) -> Result<PathBuf, String> {
    let could_not = |e| format!("could not write {}: {e}", path.display());
    if !std::fs::read(path).is_ok_and(|on_disk| on_disk == code.as_bytes()) {
        crate::fs_ops::atomic_write(path, code.as_bytes()).map_err(could_not)?;
    }
    crate::store_package::seen_by_others(path).map_err(could_not)
}

/// Environment for a program that runs latexmk by itself on our behalf. texlab
/// does, as soon as a document opens: it copies the project's rc file to a temp
/// folder and starts latexmk there to learn the output folders, which runs the
/// Perl in it. We do not control that command line, but latexmk reads the file
/// named here first, and this one tells it to read no others.
#[cfg(desktop)]
pub fn ignore_rc_files_env(app: &tauri::AppHandle) -> Result<(&'static str, PathBuf), String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    write_ignore_file(&dir.join("latexmk-ignore-rc.pl"))
}

#[cfg(desktop)]
fn write_ignore_file(path: &Path) -> Result<(&'static str, PathBuf), String> {
    let path = perl_readable(&write_perl(path, "$auto_rc_use = 0;\n1;\n")?);
    // latexmk only warns about a file it does not find here, and then runs the
    // project's own.
    if !in_system_code_page(&path) {
        return Err(format!("latexmk cannot open {}", path.display()));
    }
    Ok(("LATEXMKRCSYS", path))
}

/// Load exactly these rc files and no others.
pub(crate) fn load_args(rc_files: &[PathBuf]) -> Vec<String> {
    let mut args = vec!["-norc".to_string()];
    for rc in rc_files {
        if let Some(rc) = perl_readable(rc).to_str() {
            args.push("-r".into());
            args.push(rc.to_string());
        }
    }
    args
}

/// Perl on Windows sees its arguments in the system code page, so a home folder
/// spelled with other letters arrives as `C:\Users\??` and latexmk gives up. The
/// short (8.3) form of the same path is plain ASCII.
#[cfg(windows)]
fn perl_readable(path: &Path) -> PathBuf {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;

    if path.as_os_str().is_ascii() {
        return path.to_path_buf();
    }
    let long: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut short = vec![0u16; 1024];
    // SAFETY: `long` is NUL-terminated, and the length passed is the length of
    // the buffer behind the pointer.
    let len = unsafe { GetShortPathNameW(long.as_ptr(), short.as_mut_ptr(), short.len() as u32) };
    // 0 is a failure, and a value past the buffer means it did not fit. A volume
    // without short names returns the long form, which is no worse than before.
    match short.get(..len as usize) {
        Some(short) if len > 0 => PathBuf::from(OsString::from_wide(short)),
        _ => path.to_path_buf(),
    }
}

#[cfg(not(windows))]
fn perl_readable(path: &Path) -> PathBuf {
    path.to_path_buf()
}

/// Whether Perl can be told this path at all, see [`perl_readable`].
#[cfg(windows)]
fn in_system_code_page(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Globalization::{
        CP_ACP, CP_UTF8, GetACP, WC_NO_BEST_FIT_CHARS, WideCharToMultiByte,
    };

    // SAFETY: takes nothing and only reads a setting.
    if path.as_os_str().is_ascii() || unsafe { GetACP() } == CP_UTF8 {
        return true;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    let mut replaced = 0;
    // SAFETY: the length is that of the buffer behind the pointer. With an output
    // size of 0 nothing but the flag is written.
    let len = unsafe {
        WideCharToMultiByte(
            CP_ACP,
            WC_NO_BEST_FIT_CHARS,
            wide.as_ptr(),
            wide.len() as i32,
            std::ptr::null_mut(),
            0,
            std::ptr::null(),
            &mut replaced,
        )
    };
    len > 0 && replaced == 0
}

#[cfg(all(desktop, not(windows)))]
fn in_system_code_page(_: &Path) -> bool {
    true
}

/// The machine-wide and per-user rc files latexmk would have picked, resolved
/// the way latexmk does it. A path that is not absolute, not a regular file, or
/// inside the project is dropped.
fn own_rc_files(project_root: &Path, env: impl Fn(&str) -> Option<OsString>) -> Vec<PathBuf> {
    let var = |name: &str| env(name).filter(|v| !v.is_empty()).map(PathBuf::from);

    let system = match var("LATEXMKRCSYS") {
        Some(path) => vec![path],
        None => SYSTEM_RC_FILES.iter().map(PathBuf::from).collect(),
    };

    let home = var("HOME").or_else(|| {
        if cfg!(windows) {
            var("USERPROFILE")
        } else {
            None
        }
    });
    let config_home =
        var("XDG_CONFIG_HOME").or_else(|| home.as_ref().map(|home| home.join(".config")));
    let user = [
        config_home.map(|dir| dir.join("latexmk").join("latexmkrc")),
        home.map(|home| home.join(".latexmkrc")),
    ];

    let first_file = |mut paths: Vec<PathBuf>| {
        paths.retain(|p| p.is_absolute() && p.is_file());
        (!paths.is_empty()).then(|| paths.remove(0))
    };
    let project_root = project_root.canonicalize().ok();
    [
        first_file(system),
        first_file(user.into_iter().flatten().collect()),
    ]
    .into_iter()
    .flatten()
    .filter(|rc| match (rc.canonicalize(), &project_root) {
        (Ok(rc), Some(root)) => !rc.starts_with(root),
        _ => false,
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn temp_dir(tag: &str) -> PathBuf {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = crate::test_files::root().join(format!(
            "typeward-rc-{tag}-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "1;\n").unwrap();
    }

    fn env_with(vars: Vec<(&'static str, PathBuf)>) -> impl Fn(&str) -> Option<OsString> {
        move |name| {
            vars.iter()
                .find(|(k, _)| *k == name)
                .map(|(_, v)| v.clone().into_os_string())
        }
    }

    #[test]
    fn finds_rc_files_in_the_root_and_beside_a_nested_entry_in_any_case() {
        let root = temp_dir("find");
        write(&root.join("LatexMkRC"));
        write(&root.join("src/.latexmkrc"));
        write(&root.join("other/latexmkrc"));
        assert_eq!(
            project_rc_files(&root, "src/main.tex"),
            vec!["LatexMkRC", "src/.latexmkrc"]
        );
        assert_eq!(
            project_rc_files(&root, "src\\main.tex"),
            vec!["LatexMkRC", "src/.latexmkrc"]
        );
        assert_eq!(project_rc_files(&root, "main.tex"), vec!["LatexMkRC"]);
    }

    #[test]
    fn the_fingerprint_follows_the_content_and_the_set_of_files() {
        let root = temp_dir("fingerprint");
        assert_eq!(fingerprint(&root, "src/main.tex"), None);
        write(&root.join("latexmkrc"));
        let first = fingerprint(&root, "src/main.tex").unwrap();
        assert_eq!(fingerprint(&root, "src/main.tex").unwrap(), first);

        std::fs::write(root.join("latexmkrc"), "system('x');\n").unwrap();
        assert_ne!(fingerprint(&root, "src/main.tex").unwrap(), first);

        write(&root.join("latexmkrc"));
        write(&root.join("src/.latexmkrc"));
        assert_ne!(fingerprint(&root, "src/main.tex").unwrap(), first);
        assert_eq!(fingerprint(&root, "main.tex").unwrap(), first);
    }

    #[test]
    fn no_grant_means_norc_even_when_nothing_was_found() {
        let root = temp_dir("norc");
        let guard = Path::new("guard.pl");
        assert_eq!(rc_args(&root, "main.tex", false, guard)[0], "-norc");
        write(&root.join(".latexmkrc"));
        let args = rc_args(&root, "main.tex", false, guard);
        assert_eq!(args[0], "-norc");
        assert!(
            !args
                .iter()
                .any(|a| a.contains("latexmkrc") && a.contains("typeward-rc-"))
        );
    }

    #[test]
    fn a_grant_lets_latexmk_find_the_root_file_and_names_a_nested_one() {
        let root = temp_dir("granted");
        write(&root.join("src/latexmkrc"));
        let guard = Path::new("guard.pl");
        assert_eq!(
            rc_args(&root, "src/main.tex", true, guard),
            vec!["-r", "src/latexmkrc", "-r", "guard.pl"]
        );
        write(&root.join(".latexmkrc"));
        assert_eq!(
            rc_args(&root, "src/main.tex", true, guard),
            vec!["-r", "guard.pl"]
        );
    }

    #[test]
    fn the_users_own_file_is_kept_and_the_config_folder_wins() {
        let root = temp_dir("own-project");
        let home = temp_dir("own-home");
        write(&home.join(".latexmkrc"));
        let env = || {
            env_with(vec![
                ("HOME", home.clone()),
                ("LATEXMKRCSYS", home.join("none")),
            ])
        };
        assert_eq!(own_rc_files(&root, env()), vec![home.join(".latexmkrc")]);

        let config = home.join(".config").join("latexmk").join("latexmkrc");
        write(&config);
        assert_eq!(own_rc_files(&root, env()), vec![config]);
    }

    #[test]
    fn a_machine_wide_file_loads_before_the_users_own() {
        let root = temp_dir("sys-project");
        let home = temp_dir("sys-home");
        write(&home.join(".latexmkrc"));
        write(&home.join("system-rc"));
        let env = env_with(vec![
            ("HOME", home.clone()),
            ("LATEXMKRCSYS", home.join("system-rc")),
        ]);
        assert_eq!(
            own_rc_files(&root, env),
            vec![home.join("system-rc"), home.join(".latexmkrc")]
        );
    }

    #[test]
    fn a_home_or_system_file_inside_the_project_is_not_the_users_own() {
        let root = temp_dir("inside");
        write(&root.join(".latexmkrc"));
        let env = env_with(vec![
            ("HOME", root.clone()),
            ("LATEXMKRCSYS", PathBuf::from("latexmkrc")),
        ]);
        assert!(own_rc_files(&root, env).is_empty());
    }

    #[test]
    fn a_directory_named_like_an_rc_file_is_skipped() {
        let root = temp_dir("dir-project");
        let home = temp_dir("dir-home");
        std::fs::create_dir_all(home.join(".latexmkrc")).unwrap();
        let env = env_with(vec![
            ("HOME", home.clone()),
            ("LATEXMKRCSYS", home.join("none")),
        ]);
        assert!(own_rc_files(&root, env).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn a_path_that_perl_would_get_with_question_marks_is_noticed() {
        use windows_sys::Win32::Globalization::{CP_UTF8, GetACP};
        assert!(in_system_code_page(Path::new(r"C:\Users\marek\guard.pl")));
        // Cherokee is in no code page but UTF-8.
        let fits = in_system_code_page(Path::new("C:\\Users\\\u{13e3}\u{13b3}\u{13a9}\\guard.pl"));
        assert_eq!(fits, unsafe { GetACP() } == CP_UTF8);
    }

    #[test]
    fn a_latexmk_started_by_the_language_server_skips_the_project_rc() {
        let Ok(latexmk) = crate::detect::resolve_program("latexmk") else {
            eprintln!("latexmk is not installed; skipping");
            return;
        };
        let dir = temp_dir("texlab");
        std::fs::write(
            dir.join(".latexmkrc"),
            "open(my $f, '>', 'RC_RAN.txt'); close $f; 1;\n",
        )
        .unwrap();
        let run = |env: Option<(&str, PathBuf)>| {
            let mut cmd = std::process::Command::new(&latexmk);
            cmd.args(["-dir-report", "NONEXISTENT.tex"])
                .current_dir(&dir)
                .envs(env);
            crate::detect::prepare_child(&mut cmd);
            cmd.output().unwrap();
        };
        let guard = write_ignore_file(&temp_dir("texlab-guard").join("ignore.pl")).unwrap();
        run(Some(guard));
        assert!(!dir.join("RC_RAN.txt").exists());
        // The control: without the guard, the same command runs the file.
        run(None);
        assert!(dir.join("RC_RAN.txt").exists());
    }
}
