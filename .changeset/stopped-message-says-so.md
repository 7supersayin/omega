---
"@omega/cli": patch
---

Fixed: when Omega stops a message because the model takes the same step again and again, the line below its last answer now names that step and how often it came. A script reads it on stderr, and in the new field `noProgress` of the `--json` record and of `run.finished` in `--events`, also for a reply that does not fit `--output-schema`. With `--output-schema`, a stopped message is no longer sent again to be corrected: its last answer says that it is not finished. The exit status is as before.
