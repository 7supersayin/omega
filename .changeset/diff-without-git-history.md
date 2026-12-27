---
"@omega/cli": patch
---

Fixed: `/diff` in a folder without a git repository no longer tells you to install git. It says that there is no history to compare with, and where you see what Omega changed. When git fails, `/diff` shows git's own words, or that it took too long.
