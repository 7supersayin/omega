---
"@omega/computer-use-provider": patch
---

Fixed: a `risk` in the computer-use policy that is no level, such as `"moderate"`, now makes the action need approval, and the reason names the word and the four levels. A known word in another case, such as `"High"`, counts as that level, also for `approvalThreshold`.
