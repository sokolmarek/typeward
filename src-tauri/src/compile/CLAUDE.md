# Compiling with programs

LaTeX and Typst through programs on the user's machine. A compiler runs what a document says, so most rules here keep a cloned project from running something else. The rules of `src-tauri/CLAUDE.md` apply too.

## latexmk

- **It always gets `-norc` unless the project has a latexmkrc grant** (`latexmkrc.rs`). An rc file is Perl that latexmk runs. Never make `-norc` depend on having found one.
- `-norc` drops the machine-wide and user rc files too, so those are passed back with `-r`, first on the command line, and only when they are regular files outside the project.
- **A grant stores a hash of the rc files**, so a pull or a sync that changes them ends it. Ask `latexmkrc_decision`, never the store. A stored refusal answers without one.
- texlab runs latexmk on the project's rc by itself, so `start_lsp` always points `LATEXMKRCSYS` at a file that switches rc loading off, grant or not.
- **It puts file names on shell command lines with only double quotes around them**, and a document picks some of those names (`\bibliography{$(program)}`, an index file, the main file). `latexmkrc::rc_args` therefore always ends with `-r latexmk-shell-guard.pl`, grant or not, which refuses such a name before the shell sees it. It wraps latexmk's own `kpsewhich` and `Run_subst`, so rerun its test after a latexmk update.
- latexmk on a native Perl ignores `NoDefaultCurrentDirectoryInExePath`, and TeX starts `bibtex` and `makeindex` by bare name even with shell-escape off. So `compile_latex` refuses a project whose folder holds a program named like a TeX tool.

## Running

- **`include_only` is validated as TeX code, not just as a path.** Chapter drafts splice names into `\includeonly{...}`, so `validated_include_only` also rejects `\ { } $ % # ~ ^ &` `"` and ASCII controls. Keep the allowlist tight.
- **Tectonic compiles `--untrusted`** unless the per-machine shell-escape grant applies.
- **`run_bounded`** has a limit of 10 minutes and a capped capture (4 MiB from the start and the last 256 KiB, so the lines that say how the run ended survive). On the deadline it kills the whole process tree: a job object per child on Windows, `setsid` and SIGKILL to the group elsewhere, because following parent links misses a compiler started by a shell that has ended.
- **The fallbacks are deliberate.** `system-tex` tries `latexmk`, then the engine when that cannot start or fails (MiKTeX sometimes ships latexmk without a usable Perl). `passes.rs` then does the work of latexmk: it runs the bibliography and index programs and repeats the engine until its files stop changing. The document names the sources of its bibliography, so they are only looked at inside the project. `tectonic` tries the bundled sidecar, then `tectonic` on PATH. A timeout triggers neither, it would double the wait.

- **A document can write into `.git` without shell-escape**, at least with MiKTeX, and git runs a hook from there at the next commit. `git_programs.rs` compares git's hooks and configuration before and after every LaTeX build, puts a warning in front of the result, and repeats it until the files change again. It is best effort: it does not follow what a hook calls. It reads files that a document may have written against it, so nothing there calls itself, every loop has a limit, and a limit that is reached counts as a change. Do not make it skip settings that look harmless, and do not give the files to libgit2.

## Reading the result

- **LaTeX diagnostics come from the `.log` file, not from the console output** (`latex_output.rs`). The output repeats the warnings of every earlier pass, and is only the fallback when a run left no log. A log counts only when this build wrote it, except after latexmk found nothing to do.
- **The document decides what stands in a log.** `read_log_file` stays a bounded read of a regular file inside the project. A path from a log goes through `project_file`, which refuses a network path before it touches the disk: on Windows, asking about `\\host\share` already signs in to that host.
