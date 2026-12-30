---
"@omega/cli": patch
---

Added: in the full-screen chat all agents of a swarm can write to each other while they work, those that only read too. An agent that you add with `/swarm add`, or that Omega adds, writes to the first ones and reads what they write, and they are told that it has joined.

Fixed: calls of agents that joined later are paced and sent again after a refusal like those of the first ones.
