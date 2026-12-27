---
"@omega/core": minor
"@omega/agent-harness": minor
---

Added: a run that ends at a limit says which one in a field, so a host need not read the message. `failureLimit: { dimension, limit }` stands beside `failureCode` in the result of a managed task, in its `run.failed` event and in the result of a harness agent. `dimension` is `tokens`, `usd`, `time` in milliseconds, `model_calls`, `tool_calls`, `turns`, or `output_limit_repeated` for a run whose replies were cut at the model's output limit again and again. `runFailureLimit(error)` gives the same for an error that a run throws. Codes and messages stay as they are.
