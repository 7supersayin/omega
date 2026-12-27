---
"@omega/studio": patch
---

Fixed: in a chat, the first model call of each turn shows the messages that the model was sent: the instructions, the conversation so far, and the new message. Before, its prompt was one message with Studio's own record of the turn as JSON. "It was given" shows the new message.
