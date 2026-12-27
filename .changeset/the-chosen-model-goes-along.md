---
"@omega/cli": patch
"@omega/studio": patch
---

Fixed: the model that you choose for an agent in Studio is used everywhere on the page. **Run several inputs**, a message from Home and a message in Graph after the page was opened again ran on the agent's own model without saying so, which could cost more. They use the chosen model now, and Home the saved agent and its version too. Before the start, the number of inputs and the model stand beside the button, and on Home the model stands under the message box. When the chosen model cannot be used just now, or the list of models could not be read, the page says which one runs instead, in Chat too. Where you have chosen nothing, everything goes out as before.
