---
"@omega/core": patch
---

Added: `SocietyTreeControl.addMembers` lets more members join a swarm while it runs, each with a part of its own; they begin beside the members that work, and can be held and stopped like them. `isOver` in its answer says that the swarm takes nobody any more. `memberWorkspaceIsolation: "own-worktrees"` says that the host gives each writing member a git worktree of its own, so that the plan keeps its width.

<!-- api-compatible: @omega/core#SocietyTreeControl.addMembers - the handle comes from createSocietyTreeControl(), which returns it with the new method; an object written by hand never controlled a run, and no run calls the method, so every handle in use compiles and works as before -->
<!-- api-compatible: @omega/core#SocietyRuntimeMemberTaskControl - one more part of the merged interface, with one optional field (joining); every existing object still fits and runs as before -->
<!-- api-compatible: @omega/core/harness-os-managed-agents#SocietyRuntimeMemberTaskControl - one more part of the merged interface, with one optional field (joining); every existing object still fits and runs as before -->
<!-- api-compatible: @omega/core#DelegateSocietyOptions.memberWorkspaceIsolation - the type widened by "own-worktrees"; both values that were accepted before still are, with the same meaning -->
