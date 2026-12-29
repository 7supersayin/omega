---
"@omega/cli": patch
---

Fixed: `/merge-task` names every new file of a background task. A new folder was named without its files, and the summary of the changes left new files out. A finished task of any role that may write, such as `writer` or a role of your project, now waits for your review as a `coder` task does: `/tasks` shows `attention: ready-to-review` until `/merge-task <id>`.
