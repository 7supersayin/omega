---
"@omega/cli": minor
"@omega/agent-server": minor
"@omega/studio": minor
"@omega/studio-protocol": minor
---

Security: under `omega serve`, a caller who signs in through the project's own authentication starts runs only under names that are vouched for: names that the sign-in returns, or that this store shows the caller used before. Another `userId` or `workspaceId` is refused before anything runs, and the answer says what to change.

Upgrade: install this version and run its `omega doctor` in the project before you start its server (`--store <path>` for another store than `.omega/serve/studio.sqlite`). It says which of these concerns you and changes nothing. With the deployment token nothing changes, and runs that wait or are scheduled go on.

- **Your app sends another name than your sign-in returns**, for example an e-mail address where `authenticate` returns only an id. People who used the app before go on, new people get 403. Let `authenticate` return that name too, for example `attributes: { email }`.
- **Several people share a conversation through one `sessionId`.** It goes on for the one who used it most; for the others the name stands for a session of their own, which starts empty. To share a conversation, use a thread.
- **A program of yours signs in as one user and starts runs for other people.** It goes on for everybody if this store shows three or more of them and no one of them has more than four fifths of its runs, or ten or more. With fewer it keeps those it ran for, and the next one is refused with 403; `omega doctor` names such a program beforehand. From 2.0 every program needs the right. Give it the right in the `auth` handlers for `runs` and `threads`. In JavaScript: `principal.id === "my-back-end" ? { allow: true, actsForUsers: true } : { allow: true }`. In Python: `{"allow": True, "actsForUsers": True} if request["principal"].get("id") == "my-back-end" else True`.
- **Your store does not outlast the server**, such as a file in a container without a volume. Names are taken as sent, as before, and each start says so. From 2.0 they are checked. To check them now, write `"actsForUsers": false` beside `"path"` under `"auth"` in `omega.studio.json`, as new projects should.
- **People copy a thread in which somebody else's run waits.** In the copy that run goes on for the one who made the copy.

See "Whom a run is for" in the run API page.
