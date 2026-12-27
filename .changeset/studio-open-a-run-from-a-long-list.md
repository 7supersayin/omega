---
"@omega/studio-ui": patch
"@omega/cli": patch
---

Fixed: in Studio, a run that is opened from a long list of runs shows its question without waiting for the list. The page read every conversation and run of its lists for the names, marks and assistants of their rows, many at a time, and went on after the list was left, so that with a few hundred runs or a slow server the question could come after many seconds or not at all. These reads now take turns, for the Runs page, a project's page, Home and the list of conversations together, and they end when the list is left. When a run that asks several things at once takes more than two seconds to read, the card is now the one of its first step, not the one that was asked first.
