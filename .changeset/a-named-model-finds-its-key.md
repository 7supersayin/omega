---
"@omega/cli": patch
---

Fixed: `omega chat --model claude-opus-5-5` starts when a key of the company that has the model is in your shell: Omega asks once whether to use that key. Before, the chat opened without a model. Enter on the model marked "now" also starts a chat that could not start.
