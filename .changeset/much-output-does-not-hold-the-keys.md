---
"@omega/cli": patch
---

Fixed: when a command that you typed yourself, such as `! npm test`, had printed much, the chat stood still at its end: about 7 seconds after 1 MB of short lines, and more than a minute after 8 MB. The end is said at once now, and you can go on typing. The chat shows the first and the last five lines, as before, and Ctrl+O opens all of them. The whole output is kept with the chat until you delete that; when the line names a file that holds passwords or keys, it is not kept.
