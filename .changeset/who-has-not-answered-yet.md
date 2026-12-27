---
"@omega/cli": patch
---

Changed: when the first word of an answer takes longer than five seconds, the chat says who has not answered yet, such as `OpenAI has not answered yet · 12s`. While Omega itself is still busy before it asks the model, it says with what, and when the service cannot be reached it says `OpenAI cannot be reached, trying again · 34s`. `Thinking` now stands there only when the model does think, as far as the service reports it. Until now it said `Thinking`, and after 15 seconds `No word from the model for 18s`.

Upgrade: nothing to do.
