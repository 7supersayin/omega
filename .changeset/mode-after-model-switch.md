---
"@omega/cli": patch
---

Fixed: in the full-screen chat, the model is told which approval mode is on when you change it after `/model` or another switch of provider, such as an automatic failover. Before, it still read the mode from the moment of the switch.
