---
"@omega/cli": minor
---

Changed: the number of agents that Omega names is always the number that really works. While a team works, the row above the message box says for example "4 agents work, 36 done, 160 to come"; before, it said "200 agents work on it". When you ask for a number of agents and fewer work, the screen and the end of the message say so and why, and Omega's model is told which numbers it may name. If an answer still names more agents than there were, one line below it says what really ran. A plan stands there with the names of its tasks and which of them are done, in place of "Part 3 of 5".

Before more than 10 agents start for one message, Omega asks one question at every level except the one that only plans: how many, how many at the same time, and what they may cost where the price of the model is known. You can start all, start with 10 first, or say no. Enter starts all, Esc starts none. A yes counts in this chat up to the number in the question. A run that nobody can answer, such as `omega chat -p`, goes on as before and says on its error channel how many agents it starts.

In the result of a team that works on a plan, `maxMembers` and `maxConcurrent` now stand under `allowed`, as `agentsAtMost` and `atTheSameTimeAtMost`: they are limits, not agents.
