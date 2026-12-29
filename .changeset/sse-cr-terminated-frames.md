---
"@omega/sdk": patch
"@omega/studio-protocol": patch
---

Fixed: SSE stream parsers (`RemoteSseParser` and `StudioSseParser`) now dispatch carriage-return (`\r`) terminated frames immediately instead of holding a trailing `\r` until another byte arrives, preventing missed `studio.end` events when a server closes right after a CR-terminated frame.
