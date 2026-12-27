---
"@omega/cli": patch
---

Fixed: a search through a project with `grep`, `rg` or Omega's own search tools no longer reads the long outputs that Omega stored there itself, in `.tool-output`. A search that names this folder still reads it.
