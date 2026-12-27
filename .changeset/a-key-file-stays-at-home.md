---
"@omega/agent-server": patch
"@omega/cli": patch
---

Fixed: the key file that a deploy signs in with is not sent along when it lies in the project. `omega deploy` leaves it out, says so, and goes on.
