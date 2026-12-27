---
"@omega/cli": patch
---

Changed: a sign-in to the Future AGI gateway begins with the model that Omega takes with a key of OpenAI itself, when the gateway lists it, else with that of Anthropic, else with that of Google. The line after the sign-in names the model and, where the gateway says it, its price; `/model` has the others. A gateway that lists none of them begins as before. A model that you chose stays. With a sign-in of before, the next chat at a terminal asks the gateway once for its list and says when it begins with another model than before; a script keeps its model until you sign in anew. Before, a chat began with a small model of OpenAI, whatever the gateway had.
