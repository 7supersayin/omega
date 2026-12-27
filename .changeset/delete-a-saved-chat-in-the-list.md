---
"@omega/cli": patch
---

Added: you can delete an old chat in the list of saved chats. `/resume` has a last line, "Delete a chat"; choose one with the arrow keys and Enter, and Omega asks before it deletes. The mark starts on "Keep it". Its messages, its title, its background tasks that have ended and what memory had kept of it go; files it made and what you asked Omega to remember stay. Before, only the open chat could be deleted, with `/delete confirm`. `/delete <session-id> confirm` does the same for a saved chat without the list.

Changed: `/delete confirm` takes the ended background tasks of the open chat away too, with what they were asked and what they answered. Before, they stayed in the saved chat. When one had changed files in a checkout of its own, the receipt says where they are.
