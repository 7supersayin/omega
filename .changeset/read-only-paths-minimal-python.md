---
"@omega/core": patch
---

Fixed: on Linux with only `python3-minimal` installed, a sandbox with `readOnlyPaths` runs its commands. Each one failed with a Python traceback. Such a host now works as one without `python3`, with the same limit: a read-only path is put back after each command, but a process that the command leaves running may still change it later. Installing the full `python3` package closes this.
