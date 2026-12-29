---
"@omega/cli": patch
---

Fixed: Typing stays quicker while agents work for somebody who has answered the question about folders many hundred times. Omega read the whole list of those answers again several times for each step. It now reads it again only when the file has changed; a change still counts at the next question.
