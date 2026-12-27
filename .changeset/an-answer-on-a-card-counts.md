---
"@omega/cli": patch
---

Fixed: a yes until you close Omega for a script in another project below the open folder, such as `node shop/test.js` in your home folder, was not kept, and the same command asked again. It now counts for that script.
