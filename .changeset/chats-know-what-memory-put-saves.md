---
"@omega/cli": patch
---

Fixed: a fact that you save with `omega memory put` in a folder is known to the chats in that folder, as if you had saved it with `/remember`. The facts that you saved there before are known too. `/forget` and `omega memory delete` take such a fact away for both, and `put` says when chats know what it saved. Nothing changes where `--store`, `--memory-store` or `--workspace-id` names another place.
