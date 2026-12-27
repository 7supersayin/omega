---
"@omega/studio-adapter-bridge": minor
"@omega/studio": patch
---

Fixed: the chat of a Python LangGraph agent offers "Rerun from here" on its messages and "Edit" on yours, also on the messages of up to 20 earlier turns. They never showed: the page looked for the messages in each saved point of a run, and a run's saved points do not hold them. A saved point says now how many messages its state has and the id of the newest one. A conversation from before this version gets the two actions with its next turn, for the new messages. While such a message is answered again, the chat shows what stood above it and the message as it was sent. "Edit" is left out where LangGraph cannot go on from one: before a step that is a graph of its own, and where the graph asked a question with `interrupt()`.
