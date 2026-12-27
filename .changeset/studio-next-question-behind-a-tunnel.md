---
"@omega/studio-ui": patch
"@omega/cli": patch
---

Fixed: in Studio, a run that asks several things at once can be answered to its end where the page gets no live updates, as behind a tunnel that holds them back. After the first answer, each further one was refused with "no longer waits here" until the page was loaded again. The page now reads the run and its questions again after an answer that you give there.
