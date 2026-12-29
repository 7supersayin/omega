---
"@omega/cli": patch
---

Fixed: only the full-screen chat leaves out the line for each step of a saved workflow; the line chat prints every step with the task id as before, also when something else listens to the steps. What a workflow asks stands in the chat as one row in quotes. The list of background work beside the chat keeps its rows while a workflow goes from one step to the next.
