---
"@omega/studio": patch
"@omega/cli": patch
---

Fixed: `omega dev` that is stopped by a signal while it loads the project again leaves no process of the project behind. The process of a LangGraph project, or the one that `bridge.command` starts, could go on alone, and the next start then said `bridge_data_already_owned`. A stop with Ctrl+C was not affected. If a start still says so, a process from before is left: `ps ax | grep omega_bridge` shows it, and `kill` with its number ends it.
