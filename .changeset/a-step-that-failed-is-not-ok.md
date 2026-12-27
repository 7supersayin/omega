---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: in a long chat the model reads a list of the steps that no longer fit into its request. A step whose tool said that it failed in a field such as `"status": "failed"` was listed there as `ok`, and so was a command with an error in the chat without the full screen. The list now says that it failed, or that it may have failed, with the first words of the answer.
