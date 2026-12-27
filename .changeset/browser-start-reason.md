---
"@omega/browser-tools-provider": patch
"@omega/cli": patch
---

Fixed: when an installed browser does not start, the browser tools give the reason in short: Playwright's first line, what the browser itself said and, for missing system libraries, the command that installs them. The error held Playwright's whole launch log twice, with the command line, process ids and temporary folders, and the web chat printed all of it. The Tools tab of `omega web` now also says that the browser is unavailable, and why, until a start succeeds. The error keeps its class and still begins with `browserType.launch:`.
