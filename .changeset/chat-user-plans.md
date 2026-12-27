---
"@omega/cli": patch
---

Changed: saved plans, shared pages, offloaded runs and the lines that a chat keeps from `Remember ...` now belong to the user of the chat too: with `omega chat --user <id>`, only chats with the same `--user` list and use them. What you save with `/correct` or `/learn` still belongs to the project, and everybody who uses it can see it. So does what a chat without `--user` makes, except its plans: chats with `--user` do not use those.

The plan that `/plan` saves in a chat with `--user <id>` is that user's own file, `.omega/plans/users/<id>-<hash>/<session>.md`, and only chats with the same `--user` show it, run it, adopt it or give it to the model. A chat without `--user` keeps its plans where they were. A plan of an earlier release does not say who made it. It is used by the person whose saved chat has the session, and by nobody when several people used that session, or when the session is not saved any more and somebody in the folder uses `--user`. It stays where it is, and `/plan show` names the file.
