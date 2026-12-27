---
"@omega/cli": patch
---

Fixed: when a service fails, the chat says in one sentence what happened, keeps your message and sends it again with Enter, also when no other service is connected. Before, an error such as 502 said only "Message failed." and advised another model of the same service. The sentence tells apart: trouble at the service, too many requests, a web page in the place of the answer (often the sign-in page of a WiFi), an empty answer and one that cannot be read.

Fixed: when a service fails in the middle of a job, or its credit runs out there, the same question comes, and Enter goes on from the finished steps. Before, the chat said "Message failed.", the box was empty, and only `/retry` or `/continue` helped.

Fixed: an account without credit gets the address where to add some, for OpenAI, Anthropic, Google, OpenRouter, xAI and DeepSeek, and "I added credit: send my message again". A Google key whose Gemini API is not switched on gets Google's page for that; before, the address was cut off. A Google project that is not checked yet gets the page for that check.

Fixed: while Omega tries again by itself, the working row says why.

Fixed: an MCP server whose key is a number in the settings is named with its file and what to write. Before, the chat did not start and named neither.

Changed: another model that you choose while an answer is written is taken when the answer is done, and the chat says so: "Your next message goes to gpt-6-luna." A message that waits already goes to the new model as well. Before, the choice was refused and your next message went to the old one.

Fixed: `/retry` answers with one line and leaves the box empty when it held that same message; `/retry --json` has the details. While Ollama or LM Studio does not run, `/model` and `/login ollama` say so and how to start it, and no key is asked for. When a model on your own computer is loaded with a window that is too small, the chat says to load it with a longer one.

Fixed: an error at the start stands on a line of its own, no longer behind "starting Omega…".
