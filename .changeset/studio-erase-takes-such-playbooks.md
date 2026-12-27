---
"@omega/memory": patch
"@omega/studio": patch
"@omega/cli": patch
---

Changed: `POST /studio/v1/memory/erase` also takes a playbook that names no user and was made of an erased task of a named user, as `omega memory erase` does, and counts it with the records.
