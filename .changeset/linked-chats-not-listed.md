---
"@omega/cli": patch
---

Fixed: `omega runs list`, `omega project export`, tab completion and `omega chat --continue` now read the saved chats of the project itself only. A link to the chats of another folder that came with a cloned project is left out, also when it is a single chat file, until you trust the folder. `omega runs list` and `omega project export` say so in one line on standard error, with both ways on: remove the link, or trust the folder. A link that you made yourself is followed as before.

`omega memory erase --transcripts` names saved chat files that are links; it does not erase what is behind them.
