---
"@omega/cli": minor
---

Added: a model that runs on this computer costs $0 under `--max-budget-usd` and `/budget`, so a limit works in a chat with Ollama, LM Studio, llama.cpp or vLLM too. Omega asks the server for the file of the model and looks whether it is on this disk; a cloud model of Ollama and a proxy on a local address are not free. A server that you added with `omega providers add` is asked too, one that a project brings is not. A price that you name for a model on a server of your own counts for the limit and for `/cost`. A price of 0 counts for a local model and for a server that you added, not for a provider that Omega knows itself.
