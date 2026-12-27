---
"@omega/core": patch
"@omega/studio": patch
"@omega/cli": patch
---

Fixed: a run whose tool gives back a few megabytes is quicker, and its page no longer says "Reconnecting…" while it works. Omega read the record of such a run several times over, the record held the result about thirty times, the page's stream was closed by any single event over 1 MB, and the page read the whole run once for every checkpoint. The record of a run with more than 32 MB of events and checkpoints now names its checkpoints, as that of a very long run did; the run's event log and the API have them all, as before.
