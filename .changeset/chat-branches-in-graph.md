---
"@omega/cli": minor
"@omega/studio-protocol": minor
"@omega/studio": minor
---

Fixed: the Graph page of an agent shows the conversation as it really went. A message that you edited or answered again in Chat is a branch of its turn there ("Branch 2 of 2 · Edited message"), as in Chat; it was a turn of its own, so an answer about one customer could stand under a question about another. A message sent from a branch stays under that branch. The list of chats counts turns and branches the same way.

New: each run of a thread (`GET /studio/v1/threads/{threadId}`) has an optional `chat` with its turn and the run whose reply it follows, when it is a chat message.
