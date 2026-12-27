---
"@omega/cli": patch
---

Fixed: a chat warns once about a broken `.omega/hooks.json`, not twice. When stdout is not a terminal, as in a script, the warning goes to stderr. Before, both stood on stdout, in front of the answer; a script that looked for them there finds one on stderr now.
