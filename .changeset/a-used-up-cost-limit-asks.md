---
"@omega/cli": patch
---

Changed: when the cost limit of a chat is used up, the chat at a terminal asks how to go on: up to twice as much, another limit, or stop. The message that was not sent waits for the answer, a work that stopped in the middle goes on, and at "Stop here" the message is back in the box. Nothing is sent before you choose. At 80% one short line says how much is used, Down from the message shows it at any time and opens the same choices, and for a model without a known price one sentence says that Omega cannot keep a limit. Scripts, `--json` and the chat in lines say what they said before.
