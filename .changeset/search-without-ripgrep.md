---
"@omega/core": patch
---

Fixed: On a computer without ripgrep each search in files ran two commands, the first one only to find out again that ripgrep is missing. Now that is asked once and again after ten minutes.
