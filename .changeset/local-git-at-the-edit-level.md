---
"@omega/cli": patch
---

Changed: in a trusted folder, at the level that edits files without asking, `git add`, `git commit`, a new branch and a new tag no longer ask. They still ask when the project has checks of its own that would not run (hooks), and for everything that can lose or replace work, brings another version of your files, or talks to another computer. In a line such as `npm test && git add -A`, `npm test` needs no yes of its own any more in a trusted folder, as when it stands alone.
