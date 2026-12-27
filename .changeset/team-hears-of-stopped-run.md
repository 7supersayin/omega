---
"@omega/core": patch
---

Fixed: an agent that reads the answer of an earlier agent of its team (`defineTeam`), agent flow (`createAgentFlow`, also after a parallel step) or workflow now also reads when that agent was stopped for going in circles, and why. Before, it got an empty text, or the last words of that agent, as if they were its answer. In a workflow this holds for an agent step that takes the answer directly (by edge, `input`, `inputFrom` or `reduce`) or through input, decision and output steps. It does not hold for text that comes out of a step of another kind (a tool, a wait, an approval, a map, a nested workflow), nor for an agent inside a map or a nested workflow that is given the text from outside, nor for input that your code sends with a command. The stored output of the stopped step has the reason in `noProgress`, and `content` in it is as before.

Upgrade: nothing to change in `@omega/core`. The graph of a team, flow or workflow, its status and the outputs of its steps are as before; only the input of the agent after a stopped one has one sentence more.
