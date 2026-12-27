---
"@omega/cli": patch
---

Fixed: `omega memory erase` says how much goes when you name two selectors, such as `--workspace-id` and `--sessions`. They add up, so the whole project goes, not only the chats. At a terminal Omega now asks first, and Enter is a no; `--yes` does not ask. The notes of a chat with a name of its own, such as `main`, go with `--sessions main` when only one saved chat has that name; else they stay, and a line says so.

Upgrade: a script that you start yourself at a terminal is asked now, too; add `--yes` to it. Without a terminal, in a CI run and with `--json` nobody is asked, and the command erases what it erased before, and now also the notes of a saved chat with a name of its own.
