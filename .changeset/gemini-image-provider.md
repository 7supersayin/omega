---
"@omega/core": minor
---

Added: `createVertexGeminiImageProvider` makes pictures with Google's Gemini image models on Vertex AI. Google ended every Imagen model there on 30 June 2026, so `createVertexImagenProvider` gets a 404 for everybody; its error now says why and names the new provider. The new provider returns the same kind of image port: give it to `createDeliverableStore` as `image`, or call `generateImages` yourself. Its default model is `gemini-3.1-flash-lite-image`, at about $0.034 for a picture of 1K; `model` names another one.

Upgrade: put `createVertexGeminiImageProvider({ serviceAccount, project })` in the place of `createVertexImagenProvider`, and leave out `location` and `model`: these models run on `global`, not in a region. `sampleCount` sends one request for each picture, four at a time, and `negativePrompt` becomes a sentence of the prompt. Every Vertex AI provider now refuses a `location` with other characters than letters, digits and hyphens when you create it.
