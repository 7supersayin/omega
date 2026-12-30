---
"@omega/cli": patch
"@omega/code-worker-adapter": patch
---

Fixed: `omega chat --backend claude-code` keeps the proxy that is set up for Claude Code. The address and the key in `~/.claude/settings.json`, or both in the environment, go to Claude Code again, while its tools and the rest of those settings stay out. `omega login --from-claude` and `omega login --from-codex` connect such a proxy to Omega, `omega login anthropic --reuse` and `omega login openai --reuse` do so where the tool goes through one, and a sign-in that was revoked or is used up names it. Omega reads these settings, and a key file that they name, only where they really lie in your home folder and not in the project that is open. With `OPENAI_BASE_URL` and `OPENAI_API_KEY` set, a saved ChatGPT sign-in no longer chooses the model.
