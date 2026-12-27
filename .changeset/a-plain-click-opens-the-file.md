---
"@omega/cli": minor
---

Added: one click on what is blue in an answer opens it, also while the message box stays at the bottom of the window. Code opens in your editor at the line, and scripts such as `cart.js`, `main.py` and `run.sh` too: the editor shows their text and never runs them. A page or a picture opens with your computer's own program, a folder in the Finder, a web address in the browser. The first click on code asks once where your code should open and lists only the editors on this computer: VS Code, Cursor, Windsurf, Zed, and vim, Neovim, Helix or nano in this window. It asks nothing in the terminal of one of these editors, or when `OMEGA_EDITOR`, `VISUAL` or `EDITOR` names one. `/editor` changes it. The last row says what was opened, or why not; then the path is copied. This works in tmux too, where names were no links before. The list of files under Down has "Open in Cursor" as well. Dragging and double clicks mark text as before, and nothing that could start a program is ever opened by a click.

Fixed: `/links open` gives nano, Emacs, Helix, Cursor and the JetBrains editors the line in the form that they know. nano opened a new, empty file before. On a Mac it finds VS Code also without the `code` command, and where it finds no editor it asks for one instead of failing.
