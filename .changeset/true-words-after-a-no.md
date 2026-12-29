---
"@omega/cli": patch
---

Fixed: Omega no longer says "you said no" to a command it did not ask you about. After a change of a file that did not happen it can leave out other commands without a question, when it cannot be sure that they leave the file alone. Such a step now says "because of your no to cart.js"; opened, it says in plain words why it did not run and what to do if you want it after all. The row below the answer counts what was left out: "3 steps not run, 1 failed".
