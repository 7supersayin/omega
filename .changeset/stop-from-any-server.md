---
"@omega/cli": patch
"@omega/studio": patch
"@omega/studio-ui": patch
"@omega/studio-protocol": patch
---

Fixed: Stop works from every server that shares a store. When two `omega dev` run in one folder, or several `omega serve` use the same `--run-store-url`, Stop on one of them now also stops a run that another one executes, within about a second, and the run names who stopped it. Before, it was refused and the run went on. If the other server has crashed, the run is ended too. If it is an earlier version, the run goes on and you are told where it executes. `omega runs cancel` now waits 45 seconds so it receives the server's answer on a shared run store URL (earlier CLI releases keep their 30-second request limit).

"Stop all" goes on when it cannot stop one of the runs, and says at the end how many it stopped and why the other goes on. Before, it ended at the first one and left the rest running.
