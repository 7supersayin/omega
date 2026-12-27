---
"@omega/cli": patch
---

Fixed: a request to forget takes the saved facts that have every word it names, at most five at once. A fact with exactly these words goes alone; signs such as `+` and `#` do not count, so "I write C++" also finds "I write C#". `/forget <words>` shows them, and `/forget confirm` erases them; look at the list, because "I like fish" can also find "I do not like fish". Omega says which facts are gone and how many others have some of the words. When no fact has all of them, nothing is erased, also not with `--yes`.
