---
"@omega/studio-ui": patch
---

Fixed: on the Studio page of a running run, opened by its link or from the list, Stop did nothing, and a second tab with a running run stayed empty. The page kept six streams open, and a browser allows six connections to one server, so every later request waited. It now keeps three, and Stop is answered at once, also with two tabs open.

Stop also says that you pressed it: the button reads "Stopping…", and after five seconds without an answer a line says that the server has not answered yet.
