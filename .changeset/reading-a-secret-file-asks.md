---
"@omega/cli": patch
---

Changed: Omega asks before it reads a file that can hold secrets by its name, such as `config/.env.production` or `credentials.json`, with its own tools or with a command such as `cat`. One answer can cover the file for the whole chat. Where nobody can answer, it does not read it. Templates such as `.env.example`, `.env.test`, and every read at the level `full-access` need no question.
