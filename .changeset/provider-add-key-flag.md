---
"@omega/cli": patch
---

Fixed: `/provider add --auth-env NAME`, `--keyless` and `--key-stdin` in the full-screen chat use that flag. Before, the chat asked about the key again, and refused the command after the last question when that answer was not the same as the flag. With `--key-stdin` the key is asked for in the masked field.
