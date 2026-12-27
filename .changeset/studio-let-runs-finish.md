---
"@omega/studio-ui": minor
"@omega/studio-protocol": minor
"@omega/studio": minor
"@omega/agent-server": patch
"@omega/cli": patch
---

Added: **Let it finish**. When a saved file is about to stop a run under `omega dev`, the line that counts down has a button: your change is then loaded when the run has ended, however long it takes, and new messages wait until then too. It holds for that one restart; without a press everything goes as before. The new route is `POST /studio/v1/dev/reload/wait`, the client's method `letRunsFinish`.
