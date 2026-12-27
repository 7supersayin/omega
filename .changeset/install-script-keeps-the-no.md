---
"@omega/cli": patch
---

Fixed: `scripts/install-remote.sh` keeps the daily check for a newer version off when you turned it off, installed an older version and then install a newer one. Before, the newer one turned it on again.
