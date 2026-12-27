---
"@omega/cli": patch
---

Changed: `/login` opens the list "Accounts" once something is connected, and so does `/auth`. It has every account, key and model server that Omega can use, from every place, each with who pays, and says which one is in use and which sign-in has ended. Before, `/auth` showed a table of seven providers from one file, which said "not linked" for accounts that worked. The arrow keys and Enter do all of it: use an account, sign in again, or sign out. The letters s, r and d of the old table are gone.
