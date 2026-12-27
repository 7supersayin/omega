---
"@omega/studio": patch
---

Fixed: for a package that is not installed, `omega dev` said to install it and then restart. A restart is not needed: often it loads the agent again by itself after the install, else when you save the file. The hint says so now, also for an import that must be corrected.
