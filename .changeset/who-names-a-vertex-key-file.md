---
"@omega/studio": minor
"@omega/cli": minor
---

Changed: Studio (`omega dev`, `omega serve`) uses a service-account key file for Vertex AI that the `env` of a project's `omega.studio.json` names only when its tokens come from Google or from this machine (`token_uri`), or from the address in `OMEGA_VERTEX_TOKEN_URL`. Omega sends a request signed with your key to that address. When the file is not used, the run and the output of the server say which file it is and what to do. A key file that you name in your own environment is used as before, wherever its tokens come from. One line says where from when that is not Google.

Upgrade: only a project whose `omega.studio.json` names a key file with a token service of your company needs a change. Set `GOOGLE_APPLICATION_CREDENTIALS` in the environment of the server instead, or `OMEGA_VERTEX_TOKEN_URL` there to the address in the file.
