---
"@omega/cli": patch
---

Fixed: in the full-screen chat, a report of the wheel or of two fingers on a trackpad moves the text one row. Before it was three, so a small movement jumped. On Windows and in VS Code it stays three, because one report stands for a whole notch there; over SSH from there it is one. The number of rows can be set: `"scrollSpeed"`, 1 to 10, in `~/.omega/tui-preferences.json` on the computer where Omega runs; whoever has a wheel with notches may want 3. A report that arrived in two halves no longer leaves signs in the message box.
