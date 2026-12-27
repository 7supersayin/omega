---
"@omega/cli": patch
---

Fixed: when a project's provider is refused because it reads the key of another provider, the message now names the address that would get the key, and gives the whole `omega providers add` command for the case that you want that. The first step stays `omega providers list`. When a value in the project's file could mean something else to a shell, the way out is named in words only, as before.
