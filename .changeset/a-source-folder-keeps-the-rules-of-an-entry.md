---
"@omega/cli": minor
"@omega/hub": minor
---

Changed: `omega hub check` and `omega hub add` hold the files of a `source` folder to the rules of the entry folder, whoever's entry it is, and `omega hub new --from` holds the files of a remix to them. Texts that are not code may be larger there, 1 MiB each and 2 MiB in all. A new version holds no settings as code at the top, such as `vitest.config.ts`, and no values in an `.env.example` below it. Texts that agents read by themselves, such as `AGENTS.md`, get a warning, except the `SKILL.md` files of a skill pack. File names are read the same way for every system. `--from github:future-agi/omega@vX.Y.Z` fetches the tag of that name. When `add --force` writes into a folder that has a package.json, a lock file or an .npmrc of its own, it says that `npm install` follows them.

Upgrade: `omega hub add` refuses an entry whose files do not keep these rules, copies nothing, and names each file with the rule. If the entry is yours, `omega hub check` says what to do with each of them. If it is somebody else's, ask its author, or copy by hand what you need after you have read it.
