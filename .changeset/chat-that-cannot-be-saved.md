---
"@omega/cli": patch
---

Fixed: `omega chat` says at once when it cannot save the chat, and no longer ends with `session saved` then. With a full disk, a folder without the right to write or a folder that was removed, the full screen said nothing at all. Now the full screen says, for example, "This chat cannot be saved: the disk is full. You can go on.", and "Save a copy elsewhere" stands first in the list under Down. With `--no-tui` the line gives the reason with the folder as well and names what helps. Each answer tries again to save all of it. Another line says when the chat is saved again. The last line of the chat tells what is missing.

A chat that could not be saved at its start is saved as soon as that works, and when only `.omega` was removed while the chat runs, it is made again with the whole chat in it. While a chat cannot be saved, `/export` also takes a new `.md` or `.txt` file outside the project, for example in your home folder. `~/` in `/export ~/notes.md` now stands for your home folder. While the chat is saved, that path is refused like every other one outside the project; before, the file went into a folder named `~` in the project.

In a script the reason is on standard error. Standard output keeps its `session saved` line when there is a session to resume, and has none when there is not. The exit code is the same.
