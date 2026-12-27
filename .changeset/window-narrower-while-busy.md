---
"@omega/cli": patch
---

Fixed: a window that is made narrower while the computer is busy, with the message box right below the chat: rows of the old start stayed above the new one, in terminals that fold long rows. Omega asks for the size of the window before it draws. Now and then such rows can still stay, when the window changes in the very moment of drawing.
