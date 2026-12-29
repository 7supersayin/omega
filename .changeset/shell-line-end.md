---
"@omega/cli": patch
---

Fixed: in the full-screen chat, a `!` line, `/test`, `/lint` or `/run` that failed or timed out no longer looks done. The status line says how it ended, such as `✗ failed after 3s — exit 7`.
