---
"@omega/core": minor
"@omega/cli": patch
---

Fixed: behind `OPENAI_BASE_URL`, a model that is not of OpenAI and sees pictures, such as Claude on a gateway of your company, now sees the pictures of a tool too: a screenshot, or a picture it opens itself. Its name decides. With `OMEGA_TOOL_RESULT_IMAGES=off` none are sent. In the SDK, `createOpenAIAdaptiveProvider` takes `toolResultImageBridge: "user-message"` for it; without that option nothing changes.
