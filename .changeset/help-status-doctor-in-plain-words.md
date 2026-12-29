---
"@omega/cli": patch
---

Changed: `/help` is grouped by what you want to do, `/status` says one thing in each row (with your account, the memory and what is running), and `/doctor` says in plain words what is wrong and which one command helps. `/doctor` no longer says that everything works before your key was tested, and `omega doctor` no longer calls the browser fine when it is missing. `--json`, `/verbose` and `omega doctor --verbose` are as before.
