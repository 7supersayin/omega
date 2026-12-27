---
"@omega/cli": patch
---

Fixed: a hook in `.omega/hooks.json` is told when an edit failed. For an edit that did not match its file, `PostToolUse` got `toolResult.ok: true`, and `FileChanged` ran although no file had changed. Now `toolResult.ok` is `false`, and `PostToolUseFailure` runs in place of `FileChanged`. The same goes for every other tool whose result says `ok: false`.
