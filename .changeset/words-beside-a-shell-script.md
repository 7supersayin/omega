---
"@omega/core": patch
---

Fixed: a `DockerSandbox` and a remote sandbox check every word of a shell that is started directly, as they do in a shell line. A path behind `--exclude=` or `--ignore=` in one word no longer refuses the command of a program that Omega does not know, when all words are plain, without blanks or quotes, and none is the name of a shell or of a program that starts others, such as `nice`: `aws s3 sync . s3://bucket --exclude=.env` runs. The sandbox options in the docs have the whole rule. A script of your project that gets such a word can still open the path.

Upgrade: if a shell that is started directly has to use a protected path, take the path out of `forbiddenPaths`, `forbiddenNames` or `readOnlyNames`.
