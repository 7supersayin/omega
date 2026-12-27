---
"@omega/cli": patch
---

Fixed: `/provider default <provider> <accountId>` sets the default account in the full-screen chat, as `omega provider default` does. The next message you send in the open chat is then paid by that account, unless a key in an environment variable, or a sign-in or key from `omega login`, comes first; the chat says so. An answer that is still running is paid by the account it began with. A misspelled `/provider` word now names the closest one before the list of forms.
