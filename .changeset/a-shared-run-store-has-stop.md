---
"@omega/studio": patch
---

Fixed: with the run store in PostgreSQL (`omega serve --run-store-url`), the chat of a LangGraph agent showed no Stop while the agent answered, and a message sent meanwhile was refused. The page finds the answering run by the thread it belongs to, and the project change stream looked for threads only in the server's own file. It has them from the shared database now, so the page also hears of a thread that another server of the deployment made, renamed or deleted, and a caller who may see only some threads gets those.

Changed: an open Studio page costs that database much less. A server asked it ten times a second for the state of every run; now it asks once a second whether anything was written, and then only for the rows written since. All pages of a server share that one look.
