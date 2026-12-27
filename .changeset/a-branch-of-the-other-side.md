---
"@omega/core": patch
---

Fixed: the question before `git branch -d -r origin/x` now says that this forgets what is known here of a branch of the other side. It said that another branch has the commits too, and nobody had looked at that.
