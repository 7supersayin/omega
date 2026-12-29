---
"@omega/cli": minor
"@omega/core": patch
---

Added: you can keep talking to Omega while its agents work. A message that you send meanwhile stands in the chat at once, with a word that says whether it waits or Omega has it already. Ask how the agents are doing, or why one failed, and Omega answers from what they are doing at that moment, without waiting for them to finish.

Added: in the full-screen chat a team that writes files no longer holds up the chat. Its agents work in a copy of the folder, with the permissions that held when they started, and nobody else changes their files meanwhile. When they are done, their files come into your folder together, after your yes where edits ask.

Changed: the board of agents (`/team`) and the page of each agent show more at a glance: what each one does now, what it has found, how long it has worked and what still needs you. In a window of 200 columns or more, the panel at the right names up to 24 agents of a team one by one where there is room, and sums up those of a larger team that wait or are done. A bar shows how far a team is. The pages of a team of 1,000 agents stay quick to move through.

Changed: the time limit of an agent counts its work. It stands still while the agent waits for you or for its model; after two hours, not counting the time it waited for you, the agent ends in any case. An agent that a recoverable error ends gets one automatic second try and goes on from what it had. In your own code, `withModelFallbacks` now goes on to the next model also when a model has twice sent nothing in time.

Changed: the Future AGI theme has calmer, neutral surfaces with one accent colour. Code, changes and tables in answers are easier to read, also in a narrow window, and the full-screen chat has less that moves without a reason.

Added: pictures are shown inside the chat in terminals that support Kitty's image placeholders, such as kitty and Ghostty. Where a terminal cannot draw one, a picture is one row that you can click.

Added: `/undo` can take back single files: choose them in its list, or name one with `/undo <file>`. The files of a team go back together: when one of them has changed since, `/undo` says so and leaves them all as they are.

Fixed: Ctrl+F no longer makes the chat wait in a very long message. In tmux, copied text reaches both tmux and the clipboard of your terminal, and `/copy code` finds code below a numbered or nested point.

Changed: `/help`, `/status` and `/doctor` say in plain words what you can do, what is set and what to repair.

Fixed: when you ask what Omega remembers, the answer names your facts and recent work, without Omega's internal check notes from TrajectDB.

Fixed: Omega Studio shares one live stream of a run between browser tabs, so pages keep loading and Stop answers with several tabs open.
