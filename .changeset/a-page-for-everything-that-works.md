---
"@omega/cli": minor
---

Changed: every swarm, workflow, plan and agent of the full-screen chat has a page of its own, opened with `/team` or Ctrl+O. It says how many of its agents work, wait, are done or have failed, and what each one does, needs or found. A large swarm shows its parts, one row each, and one row for all that failed, with the reasons. A plan shows its steps by name. Up, Down, Enter and Esc are enough everywhere, a click does the same as Enter, and Esc always leads one step back to the same row. Where not all agents have a row, typing looks for a name. The question before a stop names what is stopped, what is kept and who goes on.

Changed: an agent that failed says why in plain words: too much for this model to read, no answer from the model, a key that was not accepted. Agents that ended because your plan is used up are shown as stopped in one row, with the time at which it resets when the provider names one.
