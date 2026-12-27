---
"@omega/cli": patch
---

Fixed: words that were typed where the chat asks for an API key, for example after `/model` with a company that has no key yet, were put together and saved as the key, and every message to that company failed from then on. Now Enter saves nothing and says that a key has no spaces, in the chat, in `omega setup` and in `omega login`. A key that was copied over two lines still works, now also when the text was indented.
