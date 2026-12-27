---
"@omega/cli": patch
---

Fixed: Omega installed with Volta no longer takes Volta for an Omega that runs a tool. At a terminal, `omega chat --trust-directory trusted`, `omega permissions trust-directory`, `omega mcp trust`, `omega hooks add` and the other commands that are for you and not for a model work there, as they do with npm, pnpm, mise and asdf. The same holds for an `omega` of your company that starts Omega. In a script without a terminal, start it with `volta run omega`. A command that Omega's model runs is refused as before.
