---
"@omega/cli": patch
---

Fixed: over SSH and in a container the full-screen chat signs in to Claude and to the other accounts whose page ends with a code. It has a hidden field for the code or for the address that the browser ended on, and asks again for a wrong one. Before, it refused these sign-ins there.
