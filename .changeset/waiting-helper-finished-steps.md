---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: an agent used as a tool (`createAgentTool`) that waits for a person's approval no longer runs the earlier calls of the same reply a second time once the approval is there. The result or failure of each finished call is saved with the wait, with secrets masked unless `redactToolResultSecrets` is `false`, and the agent's model reads it. It also reads what the person changed in such a call, or answered in its place. A nested agent tool goes on where it waited instead of starting over, and does not take up the wait of an earlier delegation.

Upgrade: nothing to do. An `@omega/core` run that is waiting still goes on after the update. Its saved wait does not say which calls ran: a call that may already have run, also one that was just approved, and that the agent's own journal does not answer, is not run again, and the agent's model reads a failed result that names the tool and says to check what it changed. An agent tool inside another one, both with a journal `runId` of their own and already asked a second time under an earlier version, can still read the first delegation's result, as before. A run with `onToolApprovalPending` and a `journal` now writes a tool's result to that journal as JSON has it, a date as its text. A saved wait is larger by the results it holds; the docs page on approvals lists them.
