---
"@omega/cli": patch
"@omega/agent-server": patch
---

Fixed: with `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL` at a server of your own and no model named, Omega asks for `gpt-4o` or `claude-opus-5-5` as before. When that server refuses it, the same message now goes to another model. At `OPENAI_BASE_URL` that is one that the server lists: the new default, the newest one of that family, or the only one there is. Where the server lists several others, the chat shows those and not OpenAI's, and a script reads their names. Where it lists none, and always at `ANTHROPIC_BASE_URL`, whose list Omega does not ask for, Omega tries the new default, and after that asks for a name. What worked is remembered for that address only. A model you named or saved is never replaced. The code worker and the editor server do the same with `gpt-4o-mini`. OpenAI ends both models on 14 January 2027, so without this a proxy that hands on to OpenAI would have stopped working for scripts, the code worker and editors.
