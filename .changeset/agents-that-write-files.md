---
"@omega/cli": minor
---

Added: agents of a team write files, side by side. Say "use 12 agents to build what is missing in TODO.md": each part of the work that names its files gets an agent that writes them, and no file belongs to two agents. How many work at the same time is said in the result, counted by Omega. They write into a copy of the folder, and one question at the end shows every file before anything reaches yours. Where edits do not ask, there is no question. The level that counts is the one you have set when the agents are done.

Your own rules and those of a company are applied to each file as it is written or read, by the name it has in your folder. Hooks that run after a change (`PostToolUse`, `FileChanged`) run for each file when it has arrived in your folder, and not for one that stays out.

Files that you do not take are kept. After "not now", Esc or a crash you can write "bring them in": Omega shows you the same files again, without a new agent. A file that you have changed meanwhile stays as you left it and is named.

An agent that ends without its file gets a second try, except where Omega, a rule or the provider has refused it. Then its part is named, with the reason. The numbers in the result are counted from the files on the disk. `/undo` takes all of it back. These agents run no commands: Omega connects the parts and runs the tests when the files are there. Until now agents of a team could only read, and "20 done" could mean that no file was written.
