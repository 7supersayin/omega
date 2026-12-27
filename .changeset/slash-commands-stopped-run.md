---
"@omega/cli": patch
---

Fixed: `/delegate`, `/plan`, `/btw` and background lanes no longer pass off the answer of an agent that was stopped for going in circles as a finished result. The answer stays, and one line below it says that it is not finished and which step came again; the next message reads that too. `/delegate --json` reports `ok: false` with `status: "stopped"` and the `reason`. A stopped plan step is `failed`, not `verified` (`denied`, as before, when you did not approve a call in it), the steps that build on it do not run, and `/plan retry` runs it again; a stopped draft is not run as a plan. The plan goes on with the steps that do not depend on the stopped one (in a plan that names no dependencies, as one saved by 1.9 does, all later steps wait), also when a tool in it words its own error like a refusal, which ended the plan before. The exit status stays as it was.
