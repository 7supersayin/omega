---
"@omega/cli": patch
---

Fixed: in the chat, `/save ~/Desktop/prices.md` puts the answer on your Desktop. Before, it said "Saved" and made a folder named `~` inside the project. `/export ~/Desktop/chat.md` works too, where it was refused. Both take a whole path as well, but only for a new file in a folder that is there, and both stay out of the places of settings, keys and programs. The sentence behind them names the true place. In a script both work as before.
