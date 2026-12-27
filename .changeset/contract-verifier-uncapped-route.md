---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: `omega chat "..." --contract-verifier on` now checks the work with a ChatGPT login too. The verifier put an output limit on its requests, and that service takes none, so every check failed before it was sent. Each check sends more requests on your ChatGPT plan.

Upgrade: nothing to do. In `@omega/core`, `runExecutableContractVerification` and the `contractVerifier` run option leave `maxOutputTokens` out for a provider that declares `honorsMaxOutputTokens: false`. Every other provider gets it as before.
