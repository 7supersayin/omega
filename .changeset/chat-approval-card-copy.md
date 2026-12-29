---
"@omega/core": minor
"@omega/cli": patch
---

Added: `sandboxHomeShorthandRefusal` is exported from `@omega/core`.

Fixed: a sandbox path that starts with `~` is refused with a clear reason instead of writing into a folder named `~` inside the workspace. In chat, a `web_fetch` whose every target is not an http(s) URL gets no card; a recursive `file_delete` card says it deletes everything under the path; a tool call held on an approval card reads "awaiting approval" instead of "queued"; moving to an approve choice on a card whose hidden lines are not reviewed yet says why; and the `readonly` and `ci-strict` profile descriptions say the network is off for the shell only.
