---
"@omega/cli": patch
---

Fixed: `modes.defaultMode` in the managed settings now sets the permission mode that `omega chat` starts in, in the full screen and in line mode. Before, it had no effect. A flag, a permission profile and `permissionMode` in a chat config count before it, and a mode that the same settings forbid is not used.

Upgrade: before you update, administrators should look at `modes.defaultMode` in the managed settings. Chats now start in the mode it names. With `auto-edit` or `full-access`, more happens without a question than before; such a chat says so at its start in one line, with the path of the file.
