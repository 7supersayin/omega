---
"@omega/cli": patch
---

Fixed: `--max-output-tokens` and `OMEGA_MAX_OUTPUT_TOKENS` now count in the full screen and in the line chat with every service that takes a limit, as they do in a one-shot. Until now such a chat did not send the number, so an answer could be longer than the limit you set. A number above what the model writes is lowered to that, for every model whose limits ship with Omega, and one line says so. Where question and answer share the window, a message asks for no more than the question leaves; when the service still refuses the message, it goes once more: with the most that the service names, without a limit when it only says that so long an answer is not possible, and with a smaller limit when it speaks of the tokens of a minute or of your credit. When a service does not know the setting at all, the chat goes on without it and one line says that your limit is not used; a one-shot fails then, as before.
