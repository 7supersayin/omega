---
"@omega/cli": patch
"@omega/studio": patch
---

Fixed: a project with Python and JavaScript agents can open both in `omega dev`, `omega serve` and a deployment. The JavaScript ones were left out without a word. Name them in `package.json`, for example `"omega": { "agents": [{ "framework": "vercel-ai", "module": "./src/agent.ts", "export": "agent" }] }`, and they open beside the Python ones. Beside Python agents Omega starts no JavaScript that is not named there: it can be a web page, a bot or a script. When a file looks like an agent, `omega dev` and `omega serve` say so and what to write.

`omega.agents` now takes agents of the AI SDK (`vercel-ai`), Mastra (`mastra`) and LangGraph (`langgraph-js`) as well as of the Claude Agent SDK, and a mistake in the list is named.

Upgrade: if a project with Python agents already has a list `omega.agents` in `package.json`, it was ignored until now. From this version on the agents in it are started, and a deployment is refused when one of them cannot load. Remove the ones that you do not want to run; an empty list starts none.
