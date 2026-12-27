---
"@omega/cli": patch
---

Fixed: with `--json`, a `!` line in the chat shows what the command printed, and `!help` shows its text, both on stderr. Neither was shown at all, so a failed command gave only its exit code. Known secrets are masked, and of a long output the last 4,000 characters are shown. The records on stdout are unchanged; a script that joins stderr into stdout (`2>&1`) now meets these lines between them. The line about a REDUCED directory now says that `!` lines do not wait for its question.
