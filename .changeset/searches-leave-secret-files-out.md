---
"@omega/cli": patch
---

Changed: in the chat and its background commands, a search through folders such as `grep -rn price .` or `rg price`, which Omega runs without a question, now leaves out files that can hold secrets, such as `.env`, `.npmrc` and `id_rsa`, in a trusted folder too, and follows no links. Omega names what it did not search. This holds where Omega can read the line to its end and knows each option; other searches, and all with full access, run as they were written, as before. Templates such as `.env.example` are searched, also where they were left out until now.
