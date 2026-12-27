---
"@omega/cli": patch
---

Fixed: after a request such as "run `npm test` with the shell tool", the note under the answer now says whether the shell ran. Before, it took the first word of the command for the name of a tool and said "Tool not run" although the command had run. Some longer sentences, and commands whose first word holds an underscore, can still get the old note.
