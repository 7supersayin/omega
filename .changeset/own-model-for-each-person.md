---
"@omega/cli": patch
"@omega/studio": patch
---

Fixed: in Studio under `omega serve`, the model, the saved agent and its version that you choose are yours. They were kept once for each browser, so the next person who signed in there sent messages with your choice.

Upgrade: where people sign in, a choice made before this version names nobody, so nobody gets it. Before the first message that would now go out differently, Studio asks each person once what to use, and sends nothing until then. Under `omega dev`, where nobody signs in, nothing changes.
