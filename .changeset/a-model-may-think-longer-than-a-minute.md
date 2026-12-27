---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: in the chat, agents and answers no longer fail when the model thinks for longer than a minute before it sends anything. With a service on the internet, Omega waits up to nine minutes for the first sign of an answer; until now it was one minute. You can stop it at any time. To give up sooner, for example where nobody watches, set `OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS`, in milliseconds.
