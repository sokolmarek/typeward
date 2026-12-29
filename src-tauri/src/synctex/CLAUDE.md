# Jumping between source and PDF

- **There are two readers**: the `synctex` program where a TeX distribution brings it, and `reader.rs` for Tectonic alone and for tablets. `Finder` picks one. No answer is `Ok(None)`, never an error.
- **The names in a `.synctex.gz` come from the project.** `reader.rs` only compares them as text: looking one up would make Windows connect to a server it names.
- **The file can be planted**, because a project may arrive with a PDF. A few hundred bytes unpack to anything, so the work for a line is constant, what is kept is counted, and the whole read has a deadline.
- The nearest word decides the line. The first word of a line names the end of its paragraph instead, so it is left out.
