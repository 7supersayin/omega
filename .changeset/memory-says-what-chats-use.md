---
"@omega/cli": patch
---

Fixed: in more cases, `omega memory` says when the chats of the folder do not use what it saved. Facts from an `omega memory` command that you type by itself are used. Facts from a command that a script runs inside Omega are kept, but chats do not use them, also in a file that `--store` names; `/memory` lists them as not used.
