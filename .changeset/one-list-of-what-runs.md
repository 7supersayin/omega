---
"@omega/cli": patch
---

Changed: inside the full-screen chat one list holds everything that runs in it (swarms, scripts, plans, single agents and commands, each with its state and its numbers), so that every place that shows agents can take the same numbers from it. It knows all parts of a swarm before they begin, and how far each folder of a large one is.
