---
"@omega/studio": patch
---

Fixed: for a call in a run, Studio now counts the higher rates that OpenAI charges on its priority tier and for a prompt above 272,000 tokens. Both were counted at the standard rate, so such a run cost more than Studio showed. "Try this call" counts a long prompt at its higher rate too, but still shows the standard rate for a call on the priority tier. A price that you set yourself is used as it is. Calls recorded before keep the cost they have.

Upgrade: a project that has its own copy of `@omega/core` older than 1.10.0 still shows the standard rate for a priority call; with a newer copy it shows the priority rate.
