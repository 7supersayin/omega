---
"@omega/cli": patch
---

Fixed: the question about a loop, an `if` or brackets around a command that only looks, such as `(grep -R x src)`, gives the real reason now. It said that Omega cannot read the whole line, and Omega had read it.
