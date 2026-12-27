---
"@omega/cli": patch
---

Fixed: on a connection of your own, such as the address of a gateway of your company, a model that sees pictures (Claude, Gemini, GPT-4o and later) now also sees the pictures of a tool: a screenshot, or a picture it opens itself. Before, only pictures you attached reached it there. With `OMEGA_TOOL_RESULT_IMAGES=off` none are sent.
