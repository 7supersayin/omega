---
"@omega/cli": patch
---

Fixed: when a newer message did something with a command, such as moving files or publishing a package, the question before `/undo` says so, "your last message: what mv did stays", and it is marked on No. It asked about an older change with Yes marked before, and said nothing of the newer one. The line chat says it too, of all newer messages and not only of the last one; Enter stays a yes there.
