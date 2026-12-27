---
"@omega/cli": patch
---

Fixed: in a line-mode chat, `/model <provider>` with the name of the provider in use goes to that provider's default model, as in the full-screen chat. It asked for a model called `anthropic` or `openai`, which does not exist. Names that are short for a model, such as `gemini`, keep that meaning. On Azure, a local server, your own provider and a server that `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL` names, the name is still taken as a model's.
