---
"@omega/cli": patch
---

Fixed: the usage data no longer counts a command that ran without a question as an approval by the person, or a refusal by Omega itself as their "no". `omega dev` with a `NODE_OPTIONS` that loads code and `omega serve` with a project auth setting that cannot be loaded still stop with the same message and exit code, and no longer send a crash report.
