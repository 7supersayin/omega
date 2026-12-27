---
"@omega/cli": patch
---

Added: Omega updates itself while your chats are open. For a global npm install on macOS and Linux, a new version is loaded and tested beside the running one, and the open chat says once that it is ready: it starts next time, or now with `/restart`, which comes back into the same chat. Before, the update waited until you had closed every Omega window. `omega update` works the same way now: windows that are open keep running and keep their files.

The version before the current one stays on your computer, so `omega update rollback --yes` goes back without a download. When a new version does not start twice in a row, Omega goes back to the one before by itself and says so. A version that npm took back or marked deprecated is not installed by itself; when you run one, the start says so, and `omega update` goes to the newest version there is, also to an older one. Homebrew, pnpm, Yarn, bun and Windows work as before: the chat names the command, and on Windows `omega update` still needs your Omega windows closed.

Fixed: `OMEGA_AUTO_UPDATE=disabled` (or `never`, or any other word Omega does not know) now turns automatic updates off. Before, only `0`, `false`, `no` and `off` did. The same holds for an `"autoUpdate"` in `~/.omega/config.json` that is not `true` or `false`. `omega update --check` names a value it does not know.

Upgrade: the way to this version is the last update for which you close your Omega windows.
