---
"@omega/core": minor
---

Added: the `sleep` option of `createRetryingModelProvider` gets the request's abort signal as its second argument, so a wait of your own can end when the request is aborted. A `sleep` that takes only the milliseconds works as before.
