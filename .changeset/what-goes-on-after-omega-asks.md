---
"@omega/cli": patch
---

Changed: in a folder that you trust, Omega now asks each time before something is set up that goes on after Omega is closed: a new `crontab`, `at`, `launchctl load`, `systemctl enable`, `brew services start`, or a change to a file such as `~/.zshrc`, also inside a script that Omega can read, and at "edits without asking". The card says "this goes on after Omega is closed" or "this starts in every new terminal". With full access nothing asks, as before.
