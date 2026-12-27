---
"@omega/cli": patch
---

Fixed: with `/verbose on`, the line below the answer shows a still `!` again when nothing has come from the model for 30 seconds, also while Omega asks a second time. While the model thinks, a still dot takes its place after a minute, because nothing need be wrong. In a narrow window the line keeps a short "esc to stop" where that fits.
