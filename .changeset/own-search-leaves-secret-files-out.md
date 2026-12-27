---
"@omega/cli": patch
"@omega/core": patch
---

Changed: when Omega's own search through files leaves out files that can hold secrets, such as `.env.local`, `.npmrc` and `id_rsa`, it says so, with the first names and how many more there are. A file that is named is searched, and so are templates such as `.env.example` and `.env.local.example`.
