---
"@omega/cli": patch
---

Fixed: on Linux, more of the ways in which a model can run Omega keep a saved key or sign-in at the address it was saved for. The line that says so names a second way to use another address: give the key for it in the environment.

Upgrade: on Linux, in a shell that a running Omega opened, such as the terminal of an editor, a saved key no longer goes to an address that is set only there. Run the command in a terminal that Omega did not start, or give the key for that address in the environment. Restart a chat that was open during the update if its hooks use Omega with another address or change a provider.
