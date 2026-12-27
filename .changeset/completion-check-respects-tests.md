---
"@omega/cli": patch
---

Fixed: before a bug fix counts as finished, Omega can ask the model to check its work once more. That request now says that your own words about tests come first: a test you asked to leave alone stays as it is, and a new test you asked for is still written. It also lists a command that exited with an error as failed, not as ok.
