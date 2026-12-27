---
"@omega/core": minor
"@omega/cli": patch
---

Added: `createOmegaOpenAISpeechProvider` can speak through OpenAI's Realtime API. OpenAI stops `gpt-4o-mini-tts`, `tts-1` and `tts-1-hd` on 2027-01-06. Once its API refuses them, from that day on, the provider speaks with `gpt-realtime-2.1-mini`, with the same calls. It does so at `https://api.openai.com` and its regional hosts only. `speechModel: "gpt-realtime-2.1-mini"` does it today. The new `realtime` option sets the time limits and the WebSocket, and `OPENAI_REALTIME_SPEECH_MODEL` is the name of that model. The replies that `omega chat` reads aloud use it too: `/cost` and the budgets count them, Esc and Ctrl-C end them, and when one can not be spoken the chat says why.

Three things are different then:

- Speech costs about $0.025 a minute instead of $0.015. The result has `usage` with `costUsd`, and a voice turn and the deep voice pipeline have `speechUsage`.
- The voice is a talking model that is asked to read, so it can say other words. When what it said is not your text word for word, the result has `spokenText`, and `omega chat` prints a line that names the place. `realtime: { refuseOtherWords: true }` makes that an error.
- The sound is WAV or raw PCM. A program that names no format gets WAV with the content type `audio/wav`, where it got MP3 before.

Upgrade: if your program asks for `mp3`, `opus`, `aac` or `flac`, or for the voice `fable`, `nova` or `onyx` (in the chat `OMEGA_SPEECH_VOICE`), change that before 2027-01-06: the Realtime API does not have them, and the call then fails with an error that says so. If your program passes its own `fetch`, pass `realtime.webSocket` too. To keep MP3, or a voice that reads every word as it is written, use `createOmegaGoogleSpeechProvider`, or set `baseUrl` and `speechModel` to another OpenAI-compatible speech server.
