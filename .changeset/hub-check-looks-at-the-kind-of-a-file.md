---
"@omega/cli": minor
"@omega/hub": minor
---

Added: `omega hub check` looks at the kind of each file in a new version of an entry. No other name begins with a dot than `.env.example` and `.gitignore`, the entry has one package.json, and other JSON and YAML files stand in a folder. Code that no other file of the entry names gets a warning, which refuses nothing. `omega hub add` and `omega hub new --from` copy no entry with such a dot name either, wherever it comes from. Entries of the Hub and of Omega's own repository are added as before in everything else: `validateEntry` has the option `published` for that, and its result has `warnings`.

Upgrade: an entry from a folder or repository of your own, or from somebody else's, is refused when it holds a file whose name begins with a dot, a second package.json, or another JSON or YAML file at its top. The message names the file. Rename it, put it into a folder such as `data/`, or delete it. Entries that you added before stay as they are.
