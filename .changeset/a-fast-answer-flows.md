---
"@omega/cli": patch
---

Fixed: the screen keeps up while a very fast model writes its answer. Before, it stood nearly still and the text came late. A trace of the chat holds the pieces of such an answer in handfuls, so it has fewer and larger raw frames than the provider sent; the text and the order are the same.
