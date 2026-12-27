---
"@omega/cli": patch
---

Fixed: `--model apertis/gpt-6-luna`, and every other newer OpenAI model that you name at Apertis, is now asked over the Responses API, as the default model of an Apertis key already is. Over Chat Completions OpenAI takes no tools together with reasoning. If Apertis does not answer there, Omega goes on over Chat Completions.
