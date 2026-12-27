---
"@omega/studio-ui": patch
"@omega/studio": patch
"@omega/cli": patch
---

Fixed: when a run is cut off while your agent waits for your yes, Studio's start page says so. The question went away with the run, and "1 waiting for you" was gone without a word, although nothing had been answered. The page now shows it as "Withdrawn: your code reloaded" with a link to the chat, where you can ask again, until the chat goes on, for a day at most. While a saved file is about to stop a run, the start page also counts down with **Let it finish**, as Chat and Graph do.
