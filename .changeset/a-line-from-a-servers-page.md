---
"@omega/cli": patch
---

Fixed: `/mcp add` takes what most servers' own pages say as it stands: a line such as `claude mcp add --transport http …` (also for Codex, Gemini and other programs), or the JSON block for a settings file. The server is added untrusted, as before. A flag behind the server's program goes to that program, so `/mcp add git uvx mcp-server-git --repository /my/shop` works.

In the same chat, after an `/mcp add` that failed, the corrected line takes the place of the first one. A server that worked, or that you changed since, stays as it is, and the chat says how to turn it on or to begin again.

The full-screen chat says in plain words that it connects, how many tools there are, and what to do when it does not work. For a missing program such as `uvx` it says what brings it. Without the full screen the server is saved for the next start.
