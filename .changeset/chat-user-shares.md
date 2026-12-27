---
"@omega/cli": patch
---

Changed: `/share list` and `/offload list` in `omega chat` show the shared pages and offloaded runs of the chat's own `--user`, and those of chats without `--user`; `/share revoke` and `/offload review` keep to the same. An entry of an earlier release does not say who made it: the saved chats of its session tell. When they do not, no chat lists it; `/share list` says how many shared pages that is, and `/share revoke <id>` still takes such a page back. Nothing changes in a project where nobody uses `--user`. `omega memory erase --user <id>` leaves both and names how many stay.
