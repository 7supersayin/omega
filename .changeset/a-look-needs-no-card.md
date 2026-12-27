---
"@omega/cli": minor
---

Changed: Omega asks less often before commands that only look at your files, such as `ls`, `cat`, `grep` and `find` inside the open folder. After it has read a key and text from elsewhere in one message, these run without a question; every other command still asks.
