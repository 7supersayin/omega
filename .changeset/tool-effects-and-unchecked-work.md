---
"@omega/core": minor
---

Added: a failed tool result says in `effect` whether the call may have changed something (`confirmed_no_effect`, `effect_started` or `unknown`), and the journal keeps it, so a call that never started can be run again. A run takes `typedInput`, the text a person typed, and `saveTurnNotes`, which decides whether the notes of the turn are saved. The mark of a run that read flagged text names the files in `paths`.

A society can say that a member's work was not checked: `checked: false` in a criterion decision, `uncheckedCriteria` in the result. Such a member is done, neither failed nor verified. A host whose members may only read throws `MemberWriteRefusedError` for a task that writes. Without `maxRoles`, every role that is proposed for a goal is used, and `admissionMaxChildren` takes Infinity.

Upgrade: nothing to do. To keep at most five proposed roles, pass `maxRoles: 5` to `proposeSocietyRoles`.

<!-- api-compatible: @omega/core/framework#OmegaRuntimeRunOptions - one more part of the merged interface, with two optional fields (typedInput, saveTurnNotes); every existing caller compiles and runs as before -->
