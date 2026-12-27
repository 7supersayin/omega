---
"@omega/cli": patch
"@omega/browser-tools-provider": patch
---

Changed: the question before a click, a key or a text in Omega's browser has an answer for the whole site again: `Yes, for clicks, keys and texts on shop.example until I close Omega`. It names the site, ends when the browser is on another one, and does not cover what sends a form, or a button that says it sends, pays, publishes, agrees or deletes: that still asks each time. When the browser has gone to another site while the question was open, nothing is done.
