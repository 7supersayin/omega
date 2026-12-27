---
"@omega/cli": patch
---

Fixed: what a request to forget something names is decided by one rule, for `/forget` and for the model's `forget` tool. Every word has to stand in the fact as a word of its own, in every script, and a sign or a digit that makes it something else counts: `C` is not `C#`, and "1月8日" is not "11月8日". In an English request, "the", "a" and "of" need not stand there. A request can begin with "about" or "that", as in `/forget about my sister`.
