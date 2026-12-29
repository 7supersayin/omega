---
"@omega/cli": patch
---

Changed: Omega asks before it starts a script, target or file of the project whose name begins with deploy, release or publish, such as `npm run deploy`, `make release` and `./deploy.sh`. Where only the name says it, the card offers a yes for exactly that line until you close Omega. What you allowed yourself, such as `/approve npm run`, keeps counting for this question. Names that only look or build, such as `deploy:status` and `release:build`, are not asked about for their name. With full access Omega does not ask about these names.
