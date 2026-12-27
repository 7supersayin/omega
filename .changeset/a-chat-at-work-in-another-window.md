---
"@omega/cli": patch
---

Fixed: a chat that is at work in another window says so when you open it a second time, and for how long. It stood there as ended, with `/continue goes on`, and whoever followed that had the same steps run twice, side by side. Nothing of that work is started a second time now, neither by `/continue` nor by Enter nor by the model. Enter with nothing written looks on, and once the other window is done it brings in what was written there. A window that began or stopped the work itself, or was open meanwhile, reads what the other one wrote before it goes on, so what is finished there is not done again. A message that waits in the other window goes out there, and not here as well.
