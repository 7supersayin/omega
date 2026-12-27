---
"@omega/studio": patch
"@omega/cli": patch
---

Fixed: a message that you send under `omega dev` while a saved file is not loaded yet is no longer refused. It was refused after a minute when a run went on for longer (`--reload defer`), and at once when the file you had saved was the agent's own ("changed while this run was starting"); one more save could stop it. It now waits as Queued, can be stopped there, and starts on the new code. If the file does not load, the run says why.
