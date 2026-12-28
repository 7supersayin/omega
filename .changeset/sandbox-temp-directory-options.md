---
"@omega/core": minor
---

Added: `SandboxTempDirectory.applyTo` accepts an optional `options` argument (`hostTmpBlocked`) so confined runs can record whether host temporary directories are blocked.

<!-- api-compatible: @omega/core#SandboxTempDirectory.applyTo - optional third options parameter preserves all existing two-argument callers -->
