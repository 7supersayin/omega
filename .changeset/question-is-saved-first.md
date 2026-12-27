---
"@omega/cli": patch
---

Fixed: a message is in the saved chat while Omega still waits for the first word of its answer. When Omega ended hard in that time, such as through a crash, a closed terminal or a computer that switched off, the message was missing in the chat opened again. It now stands there with the line that no answer came, and `/continue` asks it again. The model is asked as early as before.

Upgrade: nothing to do.
