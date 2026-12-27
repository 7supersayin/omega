---
"@omega/core": minor
---

Added: `RunOutput.noProgress` says why a run was stopped because it made no progress: a sentence in `message`, and, when one call was repeated, the tool and how often it was called in `repeatedCall`. A run whose last calls brought nothing new has the sentence alone. A run that ended for another reason, such as low confidence, has no `noProgress`. Before, such a run ended with an empty answer and no word about it. `content`, `stopReason` and the number of model calls are as they were.

Upgrade: nothing to change in `@omega/core`. When you show or store the answer of a run, look at `noProgress` first: with it, `content` is empty or only what the model said beside its last tool call. When your `onToolResult` handler ends such a run with `{ action: "finalize", reason: "no_progress" }`, as `omega chat` does, `content` is a last answer, and `noProgress` is there too; with `noProgress` in what the handler returns, the run says it in your words. Such a run returns with its reason also when the model gives no last answer; before, it was rejected.
