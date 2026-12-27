---
"@omega/cli": patch
---

Changed: in a folder that you trust, Omega asks before it starts a script, target or file of the project whose name begins with deploy, release or publish, such as `npm run deploy`, `make release` and `./deploy.sh`, also when nothing in it shows that it sends something. What you allowed before keeps counting: after `/approve npm run`, `npm run deploy` does not ask. When only the name says it, you can allow exactly that line until you close Omega; when the script holds a command such as `vercel --prod`, each time asks as before. Names that only look or build, such as `deploy:status` and `release:build`, names with the word further behind, such as `test:deploy`, and words behind a program, such as `node cli.js release`, run as before.
