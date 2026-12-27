---
"@omega/core": patch
---

Changed: the docs say what to do when a sandbox with protected paths refuses a command line because it goes through too many folders. A loop over the packages of a monorepo is such a line, from about ten packages on in Docker and from about twenty to thirty on in a local sandbox. Let a script of your project do the loop (`sh scripts/test-all.sh`), or give shorter lines.

Upgrade: nothing to do.
