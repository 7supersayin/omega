---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: in the chat, in `omega run` and in calls through the SDK, answers and agents no longer fail when the model thinks for longer than a minute before it sends anything. Omega now waits up to nine minutes for the first sign of an answer from a hosted model, and you can stop it at any time. `omega society run` keeps its own limit: on the fixed and tree routes a member has 60 seconds, unless you set `--member-timeout` or `--max-seconds`.
