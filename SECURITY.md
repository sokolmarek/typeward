# Security policy

## Report a vulnerability

Please do not open a public issue for a security problem. Use
[Report a vulnerability](https://github.com/sokolmarek/typeward/security/advisories/new)
on the repository's Security tab. Only the maintainer can see the report.

Include the Typeward version, your operating system, and the steps or files that
show the problem. If a project triggers it, attach the smallest one that does.

Typeward is maintained by one person. You can expect a first reply within a week.
Fixes ship in a new release, and the advisory is published once that release is
out. You are credited unless you ask not to be.

## Supported versions

Only the latest release gets security fixes. Installed copies from 0.1.1 on are
offered it automatically unless you turned the update check off. Install it by
hand once over 0.1.0.

## What counts

Typeward runs on your machine and trusts you. It does not trust the content you
open or sync. These are good examples of what to report:

- Opening, compiling, or previewing a project runs a program, or reads or writes
  files outside that project, without you allowing it.
- A synced file, a reference library record, a git remote, or an AI reply does
  something other than show up as content.
- A stored password or token can be read by a project, a web page, or the app's
  own interface.
- An update is accepted without a valid signature.

These are known and not vulnerabilities:

- A project that you allowed to run shell commands runs shell commands.
- Installers that are not signed by Apple or Microsoft show a system warning. The
  release notes say which ones.
