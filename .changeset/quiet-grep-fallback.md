---
"@omega/core": patch
---

Fixed: on a machine without ripgrep, the search tool finds the files of a glob with braces such as `*.{js,ts}`; it found nothing before and did not say why. It also says that such a search reads hidden files too.

Upgrade: nothing to change.
