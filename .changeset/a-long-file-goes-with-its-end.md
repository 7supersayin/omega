---
"@omega/cli": patch
---

Changed: in the chat, a file of more than 450 lines that you give with `@` or `/add` goes along with its first 100 and its last 300 lines, and both you and the model read that. Before, it was the first 400 lines, and to the model they looked like the whole file, so it never saw the error at the end of a log. A file with very long lines is cut as well, at about 120 kB; it went along whole before. `omega -p` and scripts send what they always sent.
