import assert from "node:assert/strict";
import { test } from "node:test";
import { markTestFetch } from "@omega/core/testing";
import { createSpeechFetch, recordUtterance, withSpeechApi } from "../../speech-fake.ts";
import { main } from "./stage-options.ts";

test("transcribe and synthesize reach the provider's two requests; the turn adds audio and text", async () => {
  const { result, calls } = await withSpeechApi(() => main(recordUtterance("olá")));
  assert.deepEqual(calls[0]!.fields, {
    file: "<audio/ogg caller.ogg>", model: "gpt-transcribe", "languages[]": "pt", prompt: "Branch names: Mission, Soma."
  });
  assert.deepEqual(calls[1]!.fields, {
    model: "gpt-4o-mini-tts", input: "Recebido: olá", voice: "coral", response_format: "wav", speed: 1.1
  });
  assert.equal(result.audioFormat, "wav");
});

test("the same turn speaks through the Realtime API once OpenAI has ended its speech models", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-06T00:00:00Z") });
  const { fetch: audioApi, calls } = createSpeechFetch(globalThis.fetch);
  const ended: typeof fetch = async (input, init) => {
    const answer = await audioApi(input, init);
    return calls.at(-1)!.api === "speech" ? new Response("no such model", { status: 404 }) : answer;
  };
  t.mock.method(globalThis, "fetch", markTestFetch(ended));

  const opened: string[] = [];
  const sent: Array<Record<string, any>> = [];
  class RealtimeApi extends EventTarget {
    constructor(url: string) {
      super();
      opened.push(url);
      this.answer({ type: "session.created" });
    }
    answer(event: object) {
      queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) })));
    }
    send(data: string) {
      const event = JSON.parse(data);
      sent.push(event);
      if (event.type === "session.update") this.answer({ type: "session.updated" });
      if (event.type !== "response.create") return;
      this.answer({ type: "response.output_audio.delta", delta: Buffer.alloc(480).toString("base64") });
      this.answer({ type: "response.output_audio_transcript.done", transcript: "Recebido: olá" });
      this.answer({ type: "response.done", response: { status: "completed" } });
    }
    close() {}
  }
  const before = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  Object.defineProperty(globalThis, "WebSocket", { value: RealtimeApi, configurable: true, writable: true });
  t.after(() => {
    if (before === undefined) Reflect.deleteProperty(globalThis, "WebSocket");
    else Object.defineProperty(globalThis, "WebSocket", before);
  });

  const result = await main(recordUtterance("olá"));
  assert.deepEqual(calls.map(({ api }) => api), ["transcriptions", "speech"]);
  assert.deepEqual(opened, ["wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini"]);
  const { voice, speed } = sent[0]!.session.audio.output;
  assert.deepEqual({ voice, speed }, { voice: "coral", speed: 1.1 });
  assert.match(sent[1]!.response.instructions, /\n\nRecebido: olá$/u);
  assert.equal(result.audioFormat, "wav");
  assert.equal(result.audioContentType, "audio/wav");
  assert.equal(result.responseAudio.byteLength, 44 + 480, "a WAV header and the sound");
});
