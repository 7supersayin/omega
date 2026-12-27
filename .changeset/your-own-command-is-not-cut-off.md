---
"@omega/cli": patch
---

Fixed: a command that you type yourself on the full screen, such as `! npm install` or `! npm test`, runs until it ends or you press Esc. It was cut off after 30 seconds, and nothing had said so. Without the full screen the limit stays, for Esc cannot stop a command there, and Omega says that it ended the command and after how long. A shorter limit of your organization holds everywhere.
