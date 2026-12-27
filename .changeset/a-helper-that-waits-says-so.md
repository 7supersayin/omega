---
"@omega/cli": patch
---

Fixed: the row of a helper that waits for the model says so and for how long, for example "the model has not answered for 1m 38s". It read "nothing new for 1m 38s", which sounded as if the helper were stuck, also where only the account was slow. The line of the whole team says it when everybody waits, and a helper whose result is being checked says that.
