---
"@omega/cli": minor
---

Changed: `omega chat "your question"` opens the chat with your question when you type it at a terminal, as `omega "your question"` does, and you can go on from the answer. Before, it printed one answer and ended. Nothing changes in a pipe, when the output goes into a file, in CI, under `make` and `npm run`, and with `-p`, `--json`, `--no-tui` or another option that scripts use.

Upgrade: if a script of yours calls `omega chat "…"` and you start that script by hand in a terminal, write `omega chat -p "…"` in it. With `-p` it prints one answer and ends, as before.
