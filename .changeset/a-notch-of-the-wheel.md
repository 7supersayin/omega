---
"@omega/cli": patch
---

Changed: in the full-screen chat a notch of a mouse wheel moves three rows again in Konsole, xterm, urxvt and st, and on a Linux computer without a touchpad also in GNOME Terminal and others built on VTE, in foot, kitty and WezTerm. Since 1.15.2 it was one row there. In iTerm2, over SSH and in tmux it stays one row, because a small movement of two fingers looks the same there. A number that you have set yourself goes first.
