---
"@omega/cli": minor
---

Added: `omega fleet invoke --exit-status` makes the exit code tell how the run ended: 0 when it is done, 1 when it failed or was refused, interrupted or stopped, 4 when it is not known to be over: it still works or waits, or the connection to it was lost. Without it the exit codes stay as they were. `--timeout <seconds>` sets how long the command waits, also with `--stream`; without it the wait is 60 seconds, as before.
