---
"@omega/cli": patch
---

Fixed: when a file of the open folder that Omega read in this chat has changed since, the model is told so with your next message, and told to read it again first if its answer depends on it. Omega keeps apart, for each chat, which files it has read; a chat that you open again in the same window, or branch off with `/fork`, still knows them.
