---
"@omega/core": minor
"@omega/cli": patch
---

Fixed: an eval case and a simulated turn no longer pass when their run was stopped because it made no progress: it repeated a call, or its last calls brought nothing new. They fail with score 0 and the reason, in the result, the trace and the report. Before, such a case passed when it had no judges, when its judges only looked at the tool calls, or when what the model said beside its calls was enough for them. This holds for programs that give their runtime a `contextManager`, which is what stops such a run; without one, and so in `omega eval` and `omega simulate`, nothing changes. When a program saved its result in an eval store, the JUnit report of `omega eval runs compare` names the reason.

Upgrade: an eval suite or a simulation with `@omega/core` can now fail where it passed, when its runtime has a `RuntimeContextManager` and the agent repeats a call until the run is stopped. The new field `stopped` of the case or the turn says why. Look at what the agent repeats: the tool may not tell it what it needs to go on. A run that the context manager ends because it is unsure of it (`lowConfidence`) is judged as before.
