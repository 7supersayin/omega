---
"@omega/cli": patch
---

Fixed: `omega telemetry on` no longer creates the anonymous install id while `OMEGA_TELEMETRY=0`, `DO_NOT_TRACK=1`, `OMEGA_OFFLINE=1`, CI or a setting keeps telemetry off. The choice is saved as before, an id that exists is kept, and the first run that may send creates one.
