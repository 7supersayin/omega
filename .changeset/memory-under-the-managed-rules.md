---
"@omega/cli": patch
---

Changed: two ways of `omega memory` follow the managed settings. `omega memory proxy`, which passes the model requests of another program on to `--upstream`, does not start when `auth.allowedProviders` or `auth.allowedLoginMethods` does not permit that server, which the lists know as `gateway` or by the provider whose server it is, and it answers a request for a model that `models.allowlist` or `models.denylist` does not permit with status 403 and the rule. It asks about every model that a request names, also in `models`, `fallbacks` and `tools`. While a rule about models holds, a request that names no model, such as one with a stored prompt, gets that answer too. For memory recall with a hosted embedding model, a `models.denylist` rule for the provider or the embedding model holds too: recall then goes on with its search by words, as without a key, and says so once. Without managed settings nothing changes.

Upgrade: with `auth.allowedProviders`, add `gateway` (or the provider's name, such as `openai`) for a server that people use through `omega memory proxy`. With a provider in `models.denylist`, recall no longer embeds text with that provider.
