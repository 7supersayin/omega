---
"@omega/core": minor
---

Added: the `sleep` option of `createRetryingModelProvider` gets the request's abort signal, when it has one, as its second argument, so a wait of your own can end when the request is aborted. A `sleep` that takes only the milliseconds works as before.

<!-- api-compatible: @omega/core#ModelRetryOptions.sleep - an optional second argument is passed, so every sleep that takes only the milliseconds still type-checks and works -->

<!-- api-compatible: @omega/core/framework#ModelRetryOptions.sleep - an optional second argument is passed, so every sleep that takes only the milliseconds still type-checks and works -->

<!-- api-compatible: @omega/core/testing#ModelRetryOptions.sleep - an optional second argument is passed, so every sleep that takes only the milliseconds still type-checks and works -->
