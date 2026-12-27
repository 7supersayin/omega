---
"@omega/cli": patch
---

Fixed: an answer of a model on your own computer (Ollama, LM Studio, llama.cpp) that never ends no longer holds the chat for an hour. When the model has called its tools and then nothing more comes for three minutes, or longer on a slow computer, the tools run and the chat goes on. When it says the same thing over and over, Omega stops it and says so; what it wrote stays on the screen. One answer is at most 16,384 tokens long, unless you set `--max-output-tokens` or `OMEGA_MAX_OUTPUT_TOKENS`, or the model file has a `num_predict` of its own. Cloud models are not affected.
