---
"@omega/agent-server": patch
---

Fixed: with `OMEGA_BACKEND=azure-foundry` and no model, the error of `omega acp` that asks for your own deployment now names the deployment that Omega tried. It named `gpt-4o-mini`, also when it had tried `gpt-6-luna`.
