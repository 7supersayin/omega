---
"@omega/cli": minor
---

Changed: in a chat that nobody watches (`-p`, `--json`, a pipe), a command that the model starts without any time limit gets the usual one of a minute. A server in the foreground, such as `npm run dev`, kept such a chat waiting for ever. The model then learns that a server belongs into the background.

Upgrade: a script that relies on a command of unknown length no longer gets one from a model that sets `timeoutMs` to 0. Name the time in the question, for example "give the build 20 minutes": a limit that the model names counts as before, however long it is. A chat at a terminal does not change.
