---
"@omega/core": patch
"@omega/studio": patch
---

Fixed: when a run waits for several approvals and one of them is answered, an answer to another one by the id it had before now counts. Before, it was refused in Studio, on the run's resume route and by `omega workflow approve`, so a person who had both questions on screen had to look up the second one again. The open approval still gets a new id, and the earlier id answers it as well, once. An earlier id is refused as before when its approval was answered, refused or withdrawn, passed its deadline, is asked again with another input, reason or label, or belongs to another run.

Upgrade: a program that reads the open approvals again after each answer works as before. A program that sends an earlier id and waits for the refusal (409 `invalid_run`) to learn that the list is out of date must read the list again after each answer: while the approval is open and unchanged, its earlier id now decides it. The saved checkpoint has one more key in its state, `approvalEarlierIds`, while such an approval is open; Studio and the `checkpoints` stream leave it out.
