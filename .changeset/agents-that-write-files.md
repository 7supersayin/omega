---
"@omega/cli": minor
---

Added: agents of a team write files, all at the same time. Say "use 12 agents to build what is missing in TODO.md": each part of the work that names its files gets an agent that writes them, and no file belongs to two agents. They write into a copy of the folder, and one question at the end shows every file before anything reaches yours. Where edits do not ask, there is no question. Your own rules and those of a company are applied to each file as it is written. An agent that ends without its file gets a second try, and then the part is named. The numbers in the result are counted from the files on the disk. `/undo` takes all of it back; after Esc or a no your folder is as it was. These agents run no commands: Omega connects the parts and runs the tests when the files are there. Until now agents of a team could only read, and "20 done" could mean that no file was written.
