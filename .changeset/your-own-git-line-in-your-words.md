---
"@omega/cli": patch
---

Fixed: when Omega does not run a git command that you typed yourself, such as `! git pull`, it tells you why in words that are meant for you, and what works here: `! git fetch`, then `! git merge --ff-only REMOTE/BRANCH`. The text was written for a model and spoke of "the person".
