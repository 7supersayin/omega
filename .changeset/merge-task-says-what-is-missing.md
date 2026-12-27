---
"@omega/cli": patch
---

Fixed: `/merge-task` no longer reports a merge as applied while files of the background task are missing from your project or differ from what the task made. After the merge Omega compares them: content, links, and whether a script can still be run. The chat names each file, says where the task's own version is saved, and prints the command that brings it back.

A script (`omega chat` with piped input or `-p`) then ends with exit status 1, and `--json` has the field `mergeNotComplete` with the files. A file that the task left behind counts too, such as a log or a cache that git does not ignore.
