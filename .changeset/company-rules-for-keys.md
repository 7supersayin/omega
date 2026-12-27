---
"@omega/cli": patch
---

Fixed: commands that send a key and no model request now go by every rule about sign-ins in the managed settings (`auth`), as `omega run` does. A key that a rule does not permit is not sent, and the answer names the rule:

- `omega provider check --live` also goes by the login method and the organization. A refused check exits with code 2.
- `omega doctor --online` checks the permitted keys and shows a warning for each other one.
- `omega login anthropic` and `omega login claude` open no page, and send and store no key, when the rules do not permit it. They exit with code 2, as `omega auth login` does. `--org` now also counts in `omega login <vendor>`.
- `omega login --api-key` and `omega login --device` do the same. A rule may call the gateway `future-agi` or `gateway`, and its login method is `gateway`.
- `omega whoami`, `omega credits`, `omega subscribe` and the same views in a chat send no saved gateway login that is no longer permitted. The login stays, and `omega logout gateway` removes it. The first two exit with code 2.
- The key form of a full-screen chat asks the list of permitted providers too, before it sends or saves a key.
- `omega models refresh`, `/model refresh` and the refresh when a full-screen chat starts ask only the providers whose key is permitted.
- `omega provider rotate` saves the new key without checking it.
- `omega provider discover`, and `omega provider add` with `--discover`, do not ask the server of a provider that is not permitted.
