---
"@omega/cli": patch
---

Changed: the card for a `curl` that only reads from an address on this computer, such as `curl -s localhost:3000`, offers a yes for that port until you close Omega. Before, it asked each time, also when Omega looked ten times whether your dev server is up. The yes covers reading only: another port, sending something, following a redirect, saving into a file and every other address ask as before.
