---
"@omega/cli": minor
---

Changed: when you ask for many agents, many really work at once. "Use 200 agents" now gives every part of the work an agent of its own, 16 at the same time, or up to 32 when you ask for more. Before, a chat without any cost limit believed it had one and let four work at a time, or it made a plan of a few steps with one agent for each. The number of agents has no fixed limit; those beyond the width begin as places get free. With a cost limit, few work at the same time, as before.

Changed: when the provider refuses calls because there are too many, the agents of a team slow down together and speed up again, instead of each one coming back on its own until it gives up. No team is ended after two minutes any more. In a large team the first request goes ahead, so that the provider can use again what all of them are told, and the agents no longer get a list of all the others with every request.

Changed: `OMEGA_SOCIETY_FAN_OUT_CONCURRENCY` above 32 counts as 32 and no longer keeps the chat from starting. An ordinary question starts no agent, as before.
