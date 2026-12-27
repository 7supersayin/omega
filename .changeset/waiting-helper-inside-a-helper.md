---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: an agent used as a tool (`createAgentTool`), or asked with `ask_agent`, can now wait for a person's approval inside another such agent that has no `journal` of its own. Its wait is saved with the wait of the agent around it, and you set nothing for it. After the approval it goes on where it stopped, and no finished step runs a second time. Before, its call failed (`Agent tool failed.`) as soon as it asked. The approval was used only if the agent around it waited too, and then finished steps could run again. As before, the run at the very outside needs a `journal`, and so does the run that asks with `ask_agent`, unless it waits inside another one itself.

Upgrade: nothing to do. A run that already waits since an earlier version does not say how far such an inner agent got. So Omega does not start it again after the update: the model of the agent around it reads that the inner agent may already have done some of its steps and that it has to look before it repeats anything, and stderr says once that an approval given to such a step has to be asked for again. The same goes for every other call of such a run: one that may already have run is not run again. When an agent without a `journal` of its own asked two questions in one reply and you approved the first one, that approved step is therefore not run after the update: the agent's model reads that it may already have run and has to be checked.
