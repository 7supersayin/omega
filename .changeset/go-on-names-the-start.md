---
"@omega/cli": patch
---

Fixed: the command that Omega names for going on with a chat has the provider, the model and the folder that you started it with, and says which of your `OMEGA_` settings to keep, such as a cost limit. After a start with only such options it was `omega chat --continue` alone, which could open another chat or go to another provider.
