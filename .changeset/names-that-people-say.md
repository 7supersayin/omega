---
"@omega/cli": patch
---

Changed: lists and lines in the chat call a model by the name that people say, `Opus 5.6` and not `claude-opus-5-6`; two models of the same name keep their ids, and typing an id still finds it. The first line of the full-screen chat, which says whose key is used, does so too. The models of the Future AGI gateway stand in the same list as all others, with the mark on the one in use. A key has one card, `Paste an API key`, whoever asks for it. The questions before a chat is deleted, before signing out and before a key is removed begin with the no, which is marked. The bottom row calls the credit of the gateway `gateway credit`.

Fixed: a model server on your computer that runs but has no model yet was said not to run. Now Omega names the command that loads one. The card of Ollama names the same one: the largest model that fits your computer. Right after a key was saved, the message box asked for a moment to connect a model first.
