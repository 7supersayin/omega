---
"@omega/cli": patch
---

Fixed: the `--json` record of a chat turn that fails keeps the work done before the failure: `toolCalls`, `toolResults`, the text written so far in `partialContent`, and a short `partialSummary`. `retries` says how often the failed request was sent again. When a server of your own (an added provider, a local proxy) does not answer, the message and the record name its address and the cause, for example a refused connection, and the fix no longer says to check the network.
