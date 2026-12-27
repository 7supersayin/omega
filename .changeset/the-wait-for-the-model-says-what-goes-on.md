---
"@omega/cli": patch
---

Changed: in the chat with the message box, while the model is awaited, the row above the box says what goes on: "Asking Opus 5.6", "Opus 5.6 works on your message", "Thinking", "Writing, 340 words". When a service that sends its answers in pieces has sent nothing for ten seconds, it says so: "No answer from Opus 5.6 for 12s, still waiting". A light goes over the words and stands still when nothing has come for ten seconds. The seconds begin with the third one.

Fixed: below an answer it says "not all ran again" only when fewer tests ran than before.
