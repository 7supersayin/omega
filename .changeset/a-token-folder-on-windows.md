---
"@omega/cli": patch
---

Fixed: on Windows, `omega deploy --control-plane` no longer stops with `EPERM: operation not permitted, fchmod` before anything is deployed. The access token of the deployment is kept in the project's `.omega` folder there too, with the rights of the folder above it.
