---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: with a model that reads little at once, a message could end with "the model context is full" after the model had made very many calls in one step, for example a mail to each of fifty customers. All of them were sent, but the answer never came. When there is no room for the results, the model now gets for each call how its answer begins, and the work goes on.
