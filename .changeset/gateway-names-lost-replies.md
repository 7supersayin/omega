---
"@omega/gateway": minor
---

Fixed: a final message that fails for a passing reason is sent again, three attempts in all, also in Teams when the connection breaks before an answer. A reply that Telegram did not take is recorded as given up and reported through `onDispatchError` with the reason; the message is not run again. The `replied` event of a message handled with `confirms` comes when the platform has accepted the reply, and an `error` event comes when it could not be delivered. `finish` of the runner takes the reason as `failure`, and `finish` of a dedupe store takes `gaveUp`.

Upgrade: nothing to do. Both new arguments are optional. If you send a final message with `retry` left out and want one attempt only, pass `retry: { maxAttempts: 1 }`.
