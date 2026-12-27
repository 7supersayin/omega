---
"@omega/cli": patch
---

Fixed: a plain `omega deploy` to a control plane or to the Future AGI platform keeps the settings and secrets that the live version has. Before, a deploy without `--env` and `--secret` took all of them away, also those set with `omega deploy env set`; for an agent that can be the key of its model. Now the command names what it kept: `Kept from revision 2: TONE, WORD (secret)`. An older control plane still drops them; then the command says so, names them and gives the way back. A deploy that is given some still replaces the whole set, and now names what falls away. With `--json` the same names are in the new fields `kept`, `gone` and `notPassed`.

Upgrade: when a script used a plain `omega deploy` to clear settings or secrets on a control plane, name them in `omega deploy env unset` instead. On the Future AGI platform take them away on the deployment page.
