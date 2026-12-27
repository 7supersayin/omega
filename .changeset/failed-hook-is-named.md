---
"@omega/cli": patch
---

Fixed: `omega chat` tells you when a hook in `.omega/hooks.json` fails or runs into its time limit. It used to go on without a word, so a broken `PreToolUse` check looked like one that had passed. The message names the hook and the exit code or the limit, and comes once for each different failure: in the terminal UI as a message, without it on stderr. The chat goes on as before.
