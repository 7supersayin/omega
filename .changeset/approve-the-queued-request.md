---
"@omega/cli": patch
---

Changed: `omega permissions approve` approves a request that `omega run --review` or a form question in chat queued only as it was queued. When its tool, arguments, permissions, callers or reason were changed in `.omega/tool-permissions.json` before you approved it, the command creates no grant, marks the request `rejected`, exits 1 and says what to do next. That holds, too, when the request was decided or had expired and the file calls it waiting again, for at least 30 days after the decision. Until now the approval covered what the file said at that moment.

Upgrade: nothing to do for a request as `omega run` queued it. A script that edits a queued request before it approves it passes the new arguments to the command instead: `omega permissions approve <permissionId> --arguments <json>`. After a refusal, run the task again and approve the new request. A request that your own code queued with a `FilePermissionStore` is approved as before.
