---
"@omega/cli": patch
---

Changed: when the service has reported that the model thinks, the chat with the message box says so until something else comes, such as "Opus 5.6 is thinking", also when nothing arrives for minutes. The row below says when the last sign came; with `/verbose on`, which has no such row, the line itself says it after a minute. Before, it said "No sign from Opus 5.6 for 40s, still waiting", and after a minute it advised to stop. When only signs of life have come, it says "Anthropic has your message". What Omega does itself for longer than a second, such as planning, has a name too.
