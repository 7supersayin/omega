---
"@omega/cli": patch
---

Changed: in a script, `omega whoami` and `omega credits` now exit with code 2, and print `"blockedByManagedSettings": true` with `--json`, when the managed settings do not permit the Future AGI login. That is also so when `auth.allowedProviders` names other providers and not `future-agi`, and when the settings name an organization and `OMEGA_ORG_ID` does not say it, even if the login belongs to that organization: set `OMEGA_ORG_ID` in such a script.
