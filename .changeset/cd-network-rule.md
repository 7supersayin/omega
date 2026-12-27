---
"@omega/cli": patch
---

Fixed: `/cd` stays in the chat when a chat with the same settings could not start in the other folder: a permission profile with a list of hosts beside `--sandbox-network full` or `off`. It says so and names two ways on. Before, `/cd` ended the chat and the new one stopped at its start. A `/cd` to a folder that is missing, not trusted or not writable now names ways on too.
