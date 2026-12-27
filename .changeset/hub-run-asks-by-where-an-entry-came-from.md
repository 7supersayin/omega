---
"@omega/cli": minor
---

Changed: `omega hub run` decides by where an entry was fetched from whether it asks before it runs it, and no longer by what the entry says about its author. `omega hub add` notes in your settings folder which copies came from Omega.

Upgrade: a copy of one of Omega's own entries that you added before has no such note, so a run of it asks. Answer the question, or fetch the entry again with `omega hub add <id> --force`, which writes over your changes to it. A script passes `--yes`.
