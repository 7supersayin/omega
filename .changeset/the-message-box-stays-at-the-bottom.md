---
"@omega/cli": minor
---

Changed: the message box stays at the bottom of the window while you scroll through the chat, also while Omega writes. The wheel, the trackpad and PageUp scroll the chat; dragging marks text and copies it; Enter in the empty box goes back to the end; Ctrl+F finds words. When you leave, your shell stands there as before, with your last question and the last answer below it.

Your terminal goes on scrolling by itself where this is not known to work or not wanted: after `/access on`, with `--plain`, on Windows, in CI, in Emacs, on a Linux console, in `tmux -CC` and in a window of fewer than 12 rows. Scripts, pipes, `--json` and `--no-tui` do not change.

Upgrade: nothing to do. To have the terminal scroll the chat as before, type `/message-box` once: it changes at once and is remembered. `omega chat --no-fullscreen` does it for one start. What you chose with `/message-box` before stays. A `/focus on` that was saved with `--fullscreen` applies there, and in other chats after you type it again.
