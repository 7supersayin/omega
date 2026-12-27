---
"@omega/cli": patch
---

Changed: a search through folders with `grep` or `rg` that Omega runs without a question now leaves out files that can hold secrets, such as `.env`, `.npmrc` and `id_rsa`, in a trusted folder too. Omega names what it left out. A search with an option that Omega does not know runs as it was written, as before.
