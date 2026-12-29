---
"@omega/cli": minor
---

Changed: `tools.allow` in the managed settings now counts. In a trusted folder a call that a rule covers runs without a question, also where nobody can answer, such as in `omega chat -p` and in background agents. For a command line a rule must cover each command in it, Omega must know every command and option, and its risk must be moderate at most: an install or a download, for example. Before, the list was accepted and approved nothing. `tools.deny`, `tools.ask`, plan mode and the sandbox come first, and only the system file can add an allow rule. In a permission profile, `tools.allow` still approves nothing.

Upgrade: if your managed settings file has a `tools.allow` list, read it before you update. A wide rule such as `*` or `terminal_exec` lets installs and downloads run without a question. Remove the list to be asked as before, or name what must still be asked about in `tools.ask`.
