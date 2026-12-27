---
"@omega/core": patch
---

Fixed: after a power cut an agent that you stopped or paused is still stopped or paused, and a server starts with its record of processes. This needs a file system that can wait for the disk; some network folders cannot. Omega waits until the disk has a change of a state; on a disk that is busy, a pause or a resume can take up to about half a second. Costs of the last seconds before the cut can still be missing.
