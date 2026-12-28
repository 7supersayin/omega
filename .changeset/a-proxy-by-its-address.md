---
"@omega/cli": minor
---

Added: connect a proxy or a model server of your own with only its address. Paste the address on the card "Connect a model", type `/login http://127.0.0.1:8317` in the chat, or run `omega login http://127.0.0.1:8317`. Omega asks for the key, which stays hidden, reads which models the server has, and the chat goes on with one of them. This works with CLIProxyAPI, LiteLLM, vLLM and others, also with servers that have only the Anthropic API (`omega provider add --anthropic-compatible <address>`), and with servers that want a header of their own.

Added: "Test it now", "Give it another key" and "Remove it" for such a server in the list Accounts, and `omega provider check <name> --live`, `omega provider test <name>` and `omega provider rotate <name>` in a shell.

Fixed: `/doctor` and `omega doctor` said "No model is connected" to a person whose chat ran on a server that they had added. They now know it, `omega doctor --online` tests it, and `/doctor` asks the server that the chat runs on, so one that has stopped is no longer "Everything works". `omega doctor --online` also tests the server in `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL`, and says when `/v1` is missing at its end.

Fixed: `omega provider add --discover` kept a key that the server had refused. It now saves nothing unless the server takes the key and says which models it has. Removing the key of an added server left the server in the list. A Codex login from an earlier Codex, whose file does not name its kind of sign-in, can be used.
