---
"@omega/agent-server": patch
---

Changed: `omega acp`, the server for code editors, now starts on `gpt-oss-120b` when `OMEGA_BACKEND=helicone` is set without a model. Before, it was `gpt-4o-mini`, which OpenAI ends on 14 January 2027. The new model reads text only, so pictures from the editor no longer work unless you name a model that reads them. Helicone takes the cheapest of its providers first, from $0.04/$0.16 per million input/output tokens; when it has to take another one, the price can be higher than before, up to $0.37/$0.79 (`gpt-4o-mini`: $0.15/$0.60).

With `OMEGA_BACKEND=azure` and no model, Omega still tries a deployment named `gpt-4o-mini`. If you have none of that name, the error now asks for the name of your own deployment.

Upgrade: to name another model on Helicone, set `OMEGA_MODEL=helicone:<model>`; `helicone:gpt-4o-mini` is the old one. For Azure, set `OMEGA_MODEL=azure:<your deployment name>`.
