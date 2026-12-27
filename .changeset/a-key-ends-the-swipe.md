---
"@omega/cli": patch
---

Fixed: End, Esc, Enter or a page key pressed while a swipe on the trackpad still runs on now holds. Before, the rest of the swipe moved the chat away again at once, so the key seemed to do nothing. A new swipe moves the chat at once when the fingers have rested for a fifth of a second. After a shorter rest its first rows can be lost, and a slow one, or one after hardly any rest, is taken for the rest of the old swipe until the fingers pause.
