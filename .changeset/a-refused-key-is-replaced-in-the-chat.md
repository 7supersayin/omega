---
"@omega/cli": patch
---

Fixed: when a provider refuses the key in a variable such as `OPENAI_API_KEY`, or that account has no credit, the chat offers "Enter another key here". The new key is used at once and in the next chats, for as long as the variable holds the refused one; with another key in it the variable counts again. Omega keeps a mark of the refused key for that, never the key. Before, the chat said to change the variable and to start Omega again. Where a key can only be changed in its place, such as at a gateway, "Connect another account or service" opens the ways to connect.

Fixed: after a failure the message in the box is no longer glued to what you type. The first letter or a paste takes its place, an arrow key or Backspace changes it, Enter sends it. An Enter that is still held from the question before does not send it.

Fixed: when the connection drops in the middle of an answer and the answer then comes whole, no line about it stays in the chat. The working row says it while it lasts.

Fixed: the replaced key counts in chats only. `omega -p` and other runs without a person send the key in the variable, as always. In the chat without the full screen a key that is pasted at the question is the answer to it, and one of another company is not sent.

Fixed: a key that you paste into the message box is a key wherever it stands there, also straight behind a word, straight before one or broken over two lines: the box hides it, and Omega asks before anything is sent. In the first message after a refused key this holds for a long value without a known form, too.

Fixed: a file that was written once more as it was is not counted as changed in the row at the end.
