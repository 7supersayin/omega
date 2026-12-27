---
"@omega/studio-ui": patch
---

Changed: Studio says what a save does to runs that are going. With `omega dev`, Graph and Chat count down to the moment they are stopped: "Your code changed. The run that is going will be stopped in 8 s; finished steps are kept." With `--reload defer` they say that your change is loaded when these runs have ended, and that new messages wait until then too. Before, only "Reloading…" stood at the top, and a message sent meanwhile seemed to be lost.
