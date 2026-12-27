---
"@omega/core": minor
---

Added: `rateLimitBackoff: { totalMs }` for `createRetryingModelProvider` and for the `retry` option of a provider. With `totalMs: 90_000` a program that embeds Omega waits out a rate limit about as long as `omega chat` does since 1.12.3; `onRetry` gets `rateLimitPause: true` for these waits. It is off unless you set it: without it a program waits as long as before.

<!-- api-compatible: @omega/core/framework#ModelRetryInfo - one more declaration of the interface adds only the optional `rateLimitPause`; nothing that was there changed -->
<!-- api-compatible: @omega/core/framework#ModelRetryOptions - one more declaration of the interface adds only the optional `rateLimitBackoff`; options without it work as before -->
