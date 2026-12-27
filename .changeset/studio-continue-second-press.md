---
"@omega/studio-ui": patch
"@omega/cli": patch
---

Fixed: in Studio, the question that Continue asks before a step runs again stays until you answer it. The second press of a double click closed it, or ran the step again where the answer lay under the pointer, and a second Enter closed it. For one second, a press at the place of the first one and an Enter with no other key before it now count as part of what brought the question. A press or a tap elsewhere counts at once; a quick tap on **Run it again** was not heard before.
