---
"@omega/cli": patch
---

Added: at a terminal `omega society run` shows every agent in a row of its own while the run goes on: who it is, what it does, how it is, for how long, and its tokens. A part of the job that nobody has begun has a row as well, and says which others it waits for. A row on top says what happens, also while "Omega is planning" and while "Omega puts the answers together", and one below says what was used and, where the price is known, what it cost so far, of your limit when you set one. A finished agent shows what it found. The answer is drawn as in the chat, without the signs of its markup, and below it stands how long the run took and what it cost. Before it begins it says how many agents may work on it, and that agents cost more than Omega alone. A pipe, CI and `--json` get the same lines as before.
