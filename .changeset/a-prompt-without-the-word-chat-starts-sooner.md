---
"@omega/cli": patch
---

Fixed: `omega -p "..."`, `omega --continue`, `omega "a question"` and every other chat started without the word `chat` now use the compiled code that Omega keeps, as `omega chat` does, and so they start sooner. Before, each of them deleted that code for the next chat.
