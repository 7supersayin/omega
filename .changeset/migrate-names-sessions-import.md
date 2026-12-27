---
"@omega/cli": patch
---

Fixed: when `omega migrate` finds no settings to bring over, but Claude Code or Codex has chats on this computer, it says so on stderr and names the command that brings them into Omega: `omega sessions import`. Before, it only said that it found nothing.
