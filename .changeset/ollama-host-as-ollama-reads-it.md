---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: Omega reads `OLLAMA_HOST` as Ollama does: `0.0.0.0` and `[::]` mean this computer, and an address without a port, such as `gpu-box`, gets port 11434.

Upgrade: if your Ollama answers on port 80 and `OLLAMA_HOST` holds only its name, write `gpu-box:80`.
