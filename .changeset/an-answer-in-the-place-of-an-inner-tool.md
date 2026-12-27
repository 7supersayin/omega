---
"@omega/core": patch
---

Fixed: an answer that a `beforeTool` middleware gives in a tool's place, `{ result }`, counts also for a tool that another tool calls: a step of a composite, a composed tool and a call from code that the model writes. The tool does not run, the `afterTool` hooks see the answer, and one with `ok: false` stops the outer call with its error, as any refusal does.

Upgrade: nothing to do. A middleware that answers this way now answers for these inner calls too.
