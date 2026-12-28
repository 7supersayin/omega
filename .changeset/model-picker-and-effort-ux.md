---
"@omega/cli": minor
---

Added: keep the models you use most at the top of the model list. `omega models pin <provider/model>`, or `/model pin` in the chat, puts a favorite below the model in use and above recent models; `unpin` takes it out again.

Added: `omega models refresh [provider]`, or `/model refresh [provider]` in the chat, reads the model lists of your connected accounts and of the servers you added, such as a local proxy. Name a provider to refresh only that one.

Changed: `--effort` and `/effort` follow the provider and model that the chat runs on. A level the model does not have becomes its closest lower level, or its lowest one, and Omega remembers a level for each provider and model separately. For a model on your own server, `omega models edit <id> --reasoning <levels>` says which levels it has.
