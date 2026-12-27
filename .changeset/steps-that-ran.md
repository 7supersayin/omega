---
"@omega/cli": patch
---

Fixed: a chat that was left while a question was open counted the step that waited for your yes. "The chat ended here after 3 steps" now counts only the steps that ran, the number stands once, and "All steps of this chat" lists them also when the chat has no answer yet.
