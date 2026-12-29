---
"@omega/cli": patch
---

Changed: in the chat and its background commands, when a search through folders with `grep` or `rg` leaves out files that can hold secrets, such as `.env`, `.npmrc` and `id_rsa`, Omega says so, with the first names and how many more there are. Templates such as `.env.example` are searched.
