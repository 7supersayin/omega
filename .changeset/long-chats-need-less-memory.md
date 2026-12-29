---
"@omega/cli": patch
---

Fixed: a chat with many long outputs took up to 2 GB of memory, and 2.5 GB after 300 messages. The full screen now clears its memory earlier, the lines that it shows of a long output no longer keep the whole output, and the function that draws the screen is not made over by Node after some hundred messages, which alone took 480 MB. If you start Node with a `--heap-growing-percent` or a `--maglev-filter` of your own, yours stays.
