---
"@omega/cli": minor
---

Added: agents of a team also write files when the chat was started in the home folder. Say "create me a game, use many agents" there: they work in one folder below it, a new one named after the work such as `~/space-game`, or the folder you name. The question before the start says which one, and at the end one line says where it is. A name that is taken gets a number, `~/space-game-2`, and a folder of yours that you did not name is asked about at every level. Nothing else of the home folder is copied, read or written by them; the home folder itself, hidden folders, folders of the system and files that a shell or the computer starts by itself are refused. When a chat was closed hard, files that agents had finished stay for "bring them in", and a copy without any is removed at the next start.
