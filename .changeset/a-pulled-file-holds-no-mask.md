---
"@omega/cli": patch
---

Fixed: `omega deploy env pull` no longer writes `[redacted]` as the value of a setting. A control plane shows that text in place of a value, and the pulled file held it for every setting. When the file was read back with `omega deploy env set --env-file`, an older control plane stored it, and the agent ran with the text `[redacted]` for each of its settings. Now such a setting stands in the file as a comment, the command says how many there are, and `--json` lists them in `masked`. `omega deploy env set` and `omega deploy` refuse a value that is exactly `[redacted]` and send nothing.

Upgrade: if you have ever used a pulled file, look into it. When it holds lines such as `TONE='[redacted]'`, the settings that stand there may hold that text on the deployment since then; no list shows it, because every value is shown as `[redacted]`. Give the real values with `omega deploy env set`, or go back to the version from before, its code too, with `omega deploy rollback <revision>` (`omega deploy revisions` lists them). Then pull the file anew or take those lines out of it.
