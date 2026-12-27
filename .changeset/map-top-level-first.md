---
"@omega/cli": patch
---

Fixed: in a large repository `/map` on a terminal now shows the top-level folders and files first. Before, one large folder could fill the list and hide the others. It also says to run `/map` again while the background scan is still going, and names `/ls <dir>` once. Output that goes to a file or a pipe is unchanged.
