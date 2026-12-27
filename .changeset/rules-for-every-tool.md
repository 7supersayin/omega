---
"@omega/cli": patch
"@omega/core": patch
"@omega/studio": patch
---

Changed: this is first of all for companies. A rule in `tools.deny` or `tools.ask` of the managed settings holds at every permission level, also for tools that only read or open pages, in the chat, for its helpers and in the other commands that run a tool. For the text of a command, `omega web` and `omega code-worker` count these rules on macOS and Linux. What you will see after the update: a tool that your file denies is refused with the rule that says so, and one that it asks about brings a card, with full access too. For a page, a search or a read, the card can allow the same site or folder for the rest of the chat; commands and changes to files ask each time, as before. A script or a nightly job goes on where only such a new question would stop it, and one line on stderr names the rule.

- A rule can name an address, such as `web_fetch:*example.com*`. It holds for each page of a call and where a page leads to another one, and the card names every address. A rule can name the path of a file, such as `file_write:*.env`.
- A rule about a file or an address also holds for a command that names it, a search of the folder above, a message with `@`, and the browser.
- `WebFetch(domain:example.com)`, `Bash(npm publish:*)` and the like are read as well. A rule that Omega cannot read to its end is named at the start and by `omega doctor`; until it is corrected, a deny refuses all of the tool that it means.
- The same holds for the permission profiles in the managed settings.
- The rules read a command as it is written and stop what they recognise. They are no replacement for a sandbox, nor for not giving Omega the credentials.
