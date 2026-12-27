---
"@omega/cli": patch
---

Fixed: the status line of the full-screen chat now says "failed", with the reason when the card names one, after a `/delegate`, `/btw` or `/plan` that failed, after a `/plan` with a failed step, and after any other command that "hit an error"; before, it said "done" with a tick or kept its old text. The next message or command that runs replaces that line, also when it is a quick one or the line is about a `!` command; what the screen opens by itself, such as `/help` or `/model`, leaves it. A command that fails beside a running message leaves the line to that message, and of commands that run at the same time the last one to end sets it. A message that was stopped for going in circles and whose last answer is empty says so and names the step that came again, where it said "Message failed".
