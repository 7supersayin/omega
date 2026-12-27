---
"@omega/cli": patch
---

Fixed: the approval card for a change to a Jupyter notebook that is saved on one line shows the changed cell. It used to show the start of the whole file twice, so the change itself was cut off. The card says that spaces and line breaks between values are not shown. A notebook that cannot be shown this way without leaving something out, for example one with the same key twice, keeps the plain diff, and so does one of more than about 1,000 lines when laid out, some 110 cells. In line mode the question about a write of the whole file shows its diff as before.
