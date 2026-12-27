---
"@omega/cli": patch
---

Fixed: a value of the managed settings that Omega does not know now counts as the strictest one of its setting, and is named. Before, it was dropped and the setting had no effect: `"network": "nothing"` left the network open, and `"disableBypassMode": "true"` or `"deny": "terminal_exec"` limited nothing. What is clearly meant is now taken as meant: one text for a list, names with commas in a list that forbids, `true` in quotes, a word in another case. For any other value `omega chat` prints one line with the file, the setting, the value and what to write, on standard error in a script, `omega doctor` shows a failed row, and a refusal by such a rule names the value in every command. A text that holds several names, such as `"shell; terminal_exec"`, has a line too, since it forbids nothing. This also holds for the permission profiles in that file.

If a rule now holds that did not hold before, your file has such a value: run `omega doctor` on that computer. The table is in the managed settings page.
