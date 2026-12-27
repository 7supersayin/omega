---
"@omega/core": patch
---

Fixed: an agent with curiosity, foraging or pressure that takes the same kind of step for many different things, such as one mail to each customer, was treated as one that gets nowhere when every answer read the same: it was told to try something else, searched for help, or felt more pressure. A step that was not taken before and worked is progress for these three too, as it is for the context manager.
