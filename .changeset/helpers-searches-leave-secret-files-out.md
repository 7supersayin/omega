---
"@omega/cli": patch
---

Changed: when a search through folders with `grep` or `rg` that a helper runs leaves out files that can hold secrets, such as `.env.production` and `id_rsa`, Omega tells the helper so, with the first names and how many more there are.
