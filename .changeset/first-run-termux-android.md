---
"@omega/cli": patch
---

Changed: in Termux on Android, `omega first-run status` ends with exit code 1 for a project with the sandbox mode `local` or `docker`, which cannot run there, and says what to change in `omega.agent.json`. A project with the mode `none` is ready there, with exit code 0, and one line says that commands run without isolation. `--json` has the same line in `termuxAndroid`. Other systems see no change.
