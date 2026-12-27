---
"@omega/cli": patch
---

Fixed: when a chat message goes to a team of agents, cautions that Omega recalls from past tool failures no longer become part of the team's task. Before, they could be the title of the plan and part of what members were asked to do. A direct answer still gets them.
