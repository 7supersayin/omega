---
"@omega/studio": patch
"@omega/studio-protocol": minor
"@omega/studio-ui": patch
---

Fixed: Studio chat now says when a reply is not an answer because the agent went in circles and was stopped. The reason stands under the reply, with what to do next. Before, the reply was empty or showed the last words of the agent as if they were the answer. In `@omega/studio-protocol`, `StudioChatAgentMessage.noProgress` holds the reason.
