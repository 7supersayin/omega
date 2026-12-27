---
"@omega/studio-ui": patch
"@omega/studio": patch
"@omega/cli": patch
---

Fixed: a fork with an edited step in Studio no longer gives an entry of a list the hidden value of another one. The page sent such a list place by place, so taking out the first of two entries gave the second one the first one's key, and nothing said so. An entry that is taken out is now named as such. Where an entry with a hidden value now reads like one of another place, the page sends the list whole: its hidden values stay while every entry that has one comes back exactly as it was shown, in any order, and else the preview names the entry and asks for the value. Changes in one or more entries, the last entry taken out and a new one at the end keep the hidden values as before.

Fixed: a fork no longer stores the word "[redacted]" over a hidden value, in the output of a step or in the state of a LangGraph graph in Python. What comes back as it was shown stays what it is, and the word anywhere else is refused.

`POST /studio/v1/runs/{runId}/fork` follows the same rule and answers 422. It takes one operation on a part of a list's entry at its word, unless that reads like another entry. An entry that comes back whole with `[redacted]` in it keeps its own value, unless another one is gone that it could be. Several operations that change parts of more than one such entry are refused, since they can come from comparing two lists.
