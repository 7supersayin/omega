---
"@omega/cli": patch
---

Fixed: `omega skill list` says on stderr which skills a chat also takes from your own skill folders and from plugins, and which skills it leaves out and why, for example a `SKILL.md` with no description. Before, it said nothing about them. The list on stdout is as before.
