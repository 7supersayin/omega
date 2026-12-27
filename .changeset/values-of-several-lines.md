---
"@omega/studio": patch
---

Fixed: Studio replaces a value of several lines from your project's `env` with `[redacted]` also where its lines stand in one, such as in the title of a conversation or of a run. The part of a value at which a cut title ends is replaced too.
