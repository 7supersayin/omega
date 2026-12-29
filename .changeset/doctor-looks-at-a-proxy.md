---
"@omega/cli": minor
---

Added: `omega doctor --proxy` asks the proxy that Claude Code or Codex is set up with, says where its key comes from without showing it, and names the `omega login` command that connects it to Omega.

Fixed: who has a Claude plan and no API key is led to `omega login claude-code` by `omega login claude`, and when a saved Claude sign-in is refused.
