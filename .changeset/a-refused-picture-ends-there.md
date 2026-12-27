---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a server that does not take pictures no longer spoils the rest of a chat. When it refuses a request because of a picture a tool has returned, the request goes out once more without it, and so do all later ones, and the chat says so in one line. That held only for the answers 400, 402, 413 and 415; now it holds for 422 too, and for a 404 or 500 that says that images are not supported, as OpenRouter and llama.cpp answer.
