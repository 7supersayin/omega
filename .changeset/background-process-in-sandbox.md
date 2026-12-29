---
"@omega/core": patch
---

Fixed: a sandbox command that starts a process in the background (`npm run dev &`) returns when the command itself has ended. Before, it was reported as a timeout and the background process was killed. That process runs on until the workspace is destroyed.

Upgrade: nothing to do.
