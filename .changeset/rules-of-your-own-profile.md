---
"@omega/cli": patch
---

Changed: a rule in `tools.deny` or `tools.ask` of a permission profile of your own holds where it names something, also for a file, an address or a tool that asks nobody by itself, and in the form `Read(./vault/**)` or `WebFetch(domain:example.com)`. When one of your profiles has such rules, the first chat with it after the update names them once and says where to change them.

- A deny about files refuses what shows a closed file, except what Git prints or packs, as `git diff` and `git show` do. It asks you where a command changes or copies a folder above it, and where one only uses the file, such as `source vault/keys.sh && npm start`. The card says which.
- A search leaves the closed files out: Omega's own search does so by itself, and `grep -r` or `rg` over a folder above is refused with that hint. That is so in a script too.
- Everything else in a script goes on as before; one line on stderr names the rule and its file.
- The rules read a command as it is written and stop what they recognise. They are no replacement for a sandbox, nor for not giving Omega the credentials.
