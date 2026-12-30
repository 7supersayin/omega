---
"@omega/cli": patch
---

Changed: Omega reads less at a start of the chat, and the chat is ready about a tenth of a second sooner in a home that was used for months. It saved the whole public list of models, 7.5 MB for more than 300 providers, and parsed all of it; now it reads, saves and parses only the providers it uses, and an older file is made short once. A chat that you type in sends its guidance on checking a change and on research in fewer words, about 5,000 characters less with the first message, and the beginning of every request stays the same, so the provider's cache of it holds. `OMEGA_CHAT_TOOL_SURFACE=full` sends the long text. Scripts and one-shot runs are sent what they were.
