---
"@omega/cli": patch
---

Changed: what your own `!` line prints of a file with passwords stays on your screen, where Omega can tell from the line or its output that it is such a file: `credentials.json`, `id_rsa`, `config/secrets.yml` and files with names like these, also when `grep -r` or `git diff` prints a part of them or of `.env`. The chat says so under the output, and the model reads only that you ran the line. The line runs as before, and nothing more is asked. What you print of any other file goes to the model with your next message, with keys masked, also of `.env.example`, of a test called `secrets.test.ts` and of a page about credentials.
