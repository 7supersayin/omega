---
"@omega/agent-server": patch
---

Fixed: the Slack, Teams, Telegram, WhatsApp and Gmail channels of `omega serve` say when the agent was stopped before it had an answer because it made no progress, and ask for the message in other words. This holds for an agent entry, for a team whose last agent was stopped, and for a workflow whose reply is or holds that agent's text. Before, the reply was only what the agent had said on the way, or that no answer was written. When parallel agents joined into one output, the line stands under the agent it is about. A reply that comes from a map or from a nested workflow that hands on only the agent's text, or that is an object your workflow builds itself, is as before, and the A2A, MCP and LangGraph routes of the server do not get the line; where they answer with the agent's record or the state of the run, the reason stands there in `noProgress`.
