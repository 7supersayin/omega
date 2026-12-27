---
"@omega/core": patch
---

Fixed: a command line for PowerShell is rated by the commands that PowerShell reads in it, in `omega chat` and in a sandbox with `commandApproval`. A command gets the same rating there as in a line for Bash.

Upgrade: a sandbox can now ask about a line for PowerShell, or refuse it where nobody can answer, when a command in it is one it asks about anyway. To let such commands run unasked, set `commandApproval.autoApproveMaxRisk` to `"high"`.
