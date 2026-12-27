---
"@omega/cli": patch
---

Changed: in a folder that you trust, Omega asks before it starts a script, target or file of the project whose name or words say deploy, publish, release, promote or roll back, such as `npm run deploy`, `make release`, `./deploy.sh` and `./run.sh --deploy production`, also when nothing in it shows that it sends something. When only the name says it, you can allow exactly that line until you close Omega; when the script holds a command such as `vercel --prod`, each time asks as before. Tests, builds and names that only look, such as `npm test -- deploy`, `build:prod` and `release:check`, run as before. The list of names is not complete.
