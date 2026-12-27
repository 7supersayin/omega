---
"@omega/cli": patch
---

Fixed: with `--backend gateway` or a server of your own, a picture no longer goes to a model that the model list knows as one that reads text only, such as `deepseek-chat`. Omega says so in one line, and the question goes on with the name of the file. A model that is not on the list gets pictures as before.
