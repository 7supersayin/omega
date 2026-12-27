---
"@omega/cli": patch
---

Changed: speech keeps to the managed settings that your company sets. If your company limits providers, sign-ins or models there, speech that works today can stop with this update until an administrator allows it (see Upgrade). The rules hold for the server in `OMEGA_SPEECH_BASE_URL` or `--speech-base-url`, when Omega turns speech into text and when it reads a reply aloud, in `omega chat`, `omega web` and `omega speech-provider check`. Don't rely on these rules in Omega's other commands yet. Nothing is sent before the rules allow it, and the refusal names the rule. Without managed settings nothing changes.

Upgrade: if your managed settings file has one of these settings and your people use speech, an administrator allows speech again like this:

- `auth.allowedProviders`: add `"gateway"`. That is the name for a server given by its address.
- `auth.allowedLoginMethods`: add `"gateway"`.
- `auth.forceLoginMethod`: if it names a sign-in in the browser, use `auth.allowedLoginMethods` in its place, with that sign-in and `"gateway"`.
- `models.allowlist`: add `"gateway/whisper-1"` for speech to text and `"gateway/gpt-4o-mini-tts"` for replies read aloud, or the models you named in `OMEGA_SPEECH_TRANSCRIBE_MODEL` and `OMEGA_SPEECH_MODEL`. If you use the server of OpenAI itself, speech to text asks for `"gateway/gpt-transcribe"` first and for `"gateway/whisper-1"` only when OpenAI refuses that; one of them is enough. Add `"gateway/gpt-realtime-2.1-mini"` there too: Omega speaks with that model once OpenAI has ended `gpt-4o-mini-tts` on 2027-01-06.
- `models.denylist`: take out the rule that matches the speech model or the provider at that address, such as `"openai/*"` for `https://api.openai.com`, or name another model or server.
