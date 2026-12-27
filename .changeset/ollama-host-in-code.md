---
"@omega/core": patch
---

Fixed: `ollama:<model>` in an agent written in code reads more forms of `OLLAMA_HOST`, as Ollama does: `:11500`, `::1`, `ollama.com`, and an address in quotes. A port that is no port counts as not given.
