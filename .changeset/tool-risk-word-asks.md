---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a tool whose `risk` is a word that is no level, such as `"moderate"`, is now asked about, and so is every tool with a risk when `approvalRiskThreshold` is such a word. Before, nothing was asked about because of its risk then. The reason names the word and the four levels. A known word in another case, such as `"High"`, now counts as that level. In an API document, an `x-omega-risk` or `x-risk` that is no level now counts as `"critical"`; before, it was left out and the operation ran unasked. This holds for runs, the permission guard, agent contracts, MCP servers and connector bundles. In a patch policy, a `maxRiskLevel` that is no level now counts as `"low"`; before, it held no patch back.

Upgrade: if `@omega/core` now asks about a tool that ran before, look at the reason. Set the tool's `risk`, `approvalRiskThreshold` or `maxRiskLevel` to `"low"`, `"medium"`, `"high"` or `"critical"`. Tools use `"medium"` where commands use `"moderate"`.
