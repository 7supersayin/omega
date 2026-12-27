---
"@omega/cli": patch
---

Fixed: in a folder that you trust, everyday lines such as `ls *.html | cut -d / -f 2`, `... | tr / ' '`, `... | sort -t /` and `... | awk -F /` need no question any more. Omega took the `/` for the top of the disk and asked about a place outside your folder.
