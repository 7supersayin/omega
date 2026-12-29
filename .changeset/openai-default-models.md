---
"@omega/core": minor
---

Added: `OPENAI_DEFAULT_MODELS` holds the OpenAI models that Omega uses when none is named, and `previousSmallOpenAiModel()` returns the small one it used before while OpenAI still serves it. `modelResponseServiceTier(response)` returns the service tier an answer came from.

Upgrade: nothing to do.
