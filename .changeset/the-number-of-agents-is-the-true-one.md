---
"@omega/cli": minor
---

Changed: the number of agents that Omega names is the number that has really begun. While a team works, the row above the message box says for example "4 agents work, 36 done, 160 to come"; before, it said "200 agents work on it". When you ask for a number of agents and fewer work, the screen says so and why, and Omega's model is told which numbers it may name. What ran stands in the row of the team below the answer. The chat without the full screen prints one line with it after each message in which agents worked, and `omega chat -p` writes that line to its error channel; with `--json` there is none. A plan stands there with the names of its tasks and which of them are done, in place of "Part 3 of 5".

Before one call starts more than 10 agents, or small ones add up to more than 10 since you wrote, Omega asks: how many, how many at the same time, and what they may cost where the price of the model is known. For a plan it says how many tasks it can have, because nobody knows yet how many agents work on them. You can start all, start with 10 first, or say no. Enter starts them when your own message asked for that many; else the question opens on No. A yes to a team counts in this chat up to the number in the question. A run that nobody can answer, such as `omega chat -p`, goes on as before and says on its error channel how many agents it starts.

A no to agents holds until you write again: no other tool starts some either, and you are not asked a second time.

Not covered by the question about many agents: where Omega asks before each task beside the chat, it still asks about each one. With full access, a script that starts agents and `wide_research` begin without a question, as before.

In the result of a team that works on a plan, `maxMembers` and `maxConcurrent` now stand under `allowed`, as `agentsAtMost` and `atTheSameTimeAtMost`: they are limits, not agents.
