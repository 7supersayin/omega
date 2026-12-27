---
"@omega/cli": patch
---

Fixed: two background helpers that only read no longer block each other in a task tree. When both named the same files or the same resource, the second was refused as a conflict, although neither can change anything. A helper that writes still does not start while another one uses its files, and a reader not while one writes them.
