---
"@omega/cli": patch
---

Changed: the question whether you trust a folder also names the permission mode it sets, its permission profiles, what its `.omega/worktree.json` does in a new worktree, and the other settings of its `.omega/chat.config.json` that count only once you trust it: more folders that may be read, a shell file or environment, private addresses for `web_fetch`, the place of worktrees, setup commands and the profile it chooses. It shows a value that is plainly no key, such as a path or `npm ci`; in the place of all else it says `[set, not shown]`, with the file that holds it. A file or folder that Omega cannot read is named with the reason. That holds for the card in the full-screen chat, the question in line mode, the one that `/cd` asks, and `omega permissions trust-directory` with its `status`. When a setting changes while the question is open, the question shows the new one before a yes counts, or says to ask again. What applies in a trusted and in an untrusted folder is as before.

Upgrade: where the card says that the window is too small to trust, make it larger, start with `omega chat --no-tui`, or answer in advance, as a script can: `omega chat --trust-directory trusted`.
