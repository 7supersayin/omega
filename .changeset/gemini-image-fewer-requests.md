---
"@omega/core": patch
---

Fixed: `createVertexGeminiImageProvider` asks for no more pictures than are still missing when an answer brings two of them. With a `sampleCount` of more than four it could send, and Google could bill, more requests than needed.
