---
"@omega/cli": patch
---

Fixed: End, Esc, Enter or a page key pressed while a swipe on the trackpad still runs on now holds, also while Omega is busy. Before, the rest of the swipe moved the chat away again at once, so the key seemed to do nothing. Now and then the last slow movements of a gentle swipe can still move the chat a few lines. A new swipe moves the chat again: at once when the fingers have rested for about half a second, with its third movement after a shorter rest. One that begins after hardly any rest, or fingers that go on without a pause, can be taken for the rest of the old swipe for about two seconds.
