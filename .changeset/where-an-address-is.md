---
"@omega/cli": patch
---

Fixed: a permission card says more exactly whether an address is on this computer, in your own network or on another computer. After a No that counts for the whole message, Omega's own browser opens only what is your own and what you typed yourself. `localhost`, `127.0.0.1`, `[::1]`, names that end in `.localhost` and `host.docker.internal` work as before.
