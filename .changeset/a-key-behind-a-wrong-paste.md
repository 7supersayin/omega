---
"@omega/cli": patch
---

Fixed: an API key that was pasted right behind something that is no key was refused once with "Paste only the key", although the field showed nothing of what came first. Now the key is taken at the first Enter.
