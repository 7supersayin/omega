---
"@omega/cli": patch
---

Fixed: words that you mark with the mouse while an answer is being written stay marked, and they are what is copied, also when the text above them changes its form: a code block that is finished and breaks its lines, or bold words whose signs go. Before, the mark could end up on other words, and those were copied. The rows of the screen stay where they are while you hold the button. If the marked words leave the chat, nothing else is shown as marked, and you still copy what you marked. Words that you find with Ctrl+F stay shown in the same way.
