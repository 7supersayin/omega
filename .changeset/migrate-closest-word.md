---
"@omega/cli": patch
---

Fixed: after a mistyped subcommand, option or source, `omega migrate` now adds the closest word on stderr, for example `Did you mean apply?`. The messages, the `--json` output and the exit codes are as before.
