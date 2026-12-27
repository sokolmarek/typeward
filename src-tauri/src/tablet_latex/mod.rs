//! What the LaTeX engine on tablets needs from Rust. The engine itself is
//! WebAssembly and runs in the webview, because a tablet has no TeX
//! installation and no way to start one. It sees no disk, so it is handed the
//! project's files (`project_files`) and the packages a document needs
//! (`packages`, `needed`), and what it writes is read back by `synctex`.

mod needed;
pub mod packages;
pub mod project_files;
pub mod synctex;
