---
"@omega/cli": patch
---

Added: you can speak to a swarm while it works, and make it larger. Ask in your own words, and Omega gives a running swarm a new direction or adds one or hundreds of agents to it. Or type it yourself: `/swarm steer <words>` reaches all agents of a swarm at their next step, `@agent <words>` reaches one of them, `/swarm add 20 <task>` adds agents, `/swarm new <task>` starts another swarm beside those that work, and `/swarm list` shows them. The page of a swarm in `/team` offers the same.

Fixed: a large swarm no longer keeps a second one waiting. While a swarm holds the answer, what you type goes to its agents at once.
