---
"@omega/sdk": minor
"@omega/agent-server": minor
---

Added: `waitForRun(id)` of `FleetClient` in `@omega/sdk`, with `FleetWaitOptions`, and `wait_for_run(id)` of the Python clients wait for a run that was already started and return it with its answer. A `FleetClientError` or `FleetError` about a started run has its id as `runId` or `run_id`.
