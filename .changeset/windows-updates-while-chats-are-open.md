---
"@omega/cli": minor
---

Added: on Windows, Omega now updates itself while your chats are open, as it does on macOS and Linux. For a global npm install in your user profile, where npm puts it, a new version is loaded and tested beside the running one, and the open chat says once that it is ready: it starts next time, or now with `/restart`. Windows that are open keep running and keep their files, and `omega update rollback --yes` goes back without a download.

Two limits stay on Windows. The way to this version is the last update for which you close your Omega windows. And after `/restart` the old process waits in the background until the chat ends.

To start the copy that npm installed instead, set `OMEGA_PLAIN_START=1` for one start, or run `omega update --plain on`; `omega doctor` says which version starts. When npm's folder is outside your user profile, `omega update` works as before, and `omega doctor` says so.
