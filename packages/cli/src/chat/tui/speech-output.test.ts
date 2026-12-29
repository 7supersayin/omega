import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OPENAI_REALTIME_SPEECH_MODEL, type OmegaSpeechProvider } from "@omega/core";
import {
  createTuiSpeechOutput,
  otherWordsLine,
  speechFailureReason,
  spokenTextForReply,
  tuiSpeechOutputEnabled,
} from "./speech-output.js";

function testProvider(onSynthesize: (text: string) => void): OmegaSpeechProvider {
  return {
    id: "test-speech",
    supports: ["audio", "text"],
    async transcribe() {
      return { text: "" };
    },
    async synthesize({ text }) {
      onSynthesize(text);
      return { audio: new Uint8Array([1, 2, 3]), format: "mp3", contentType: "audio/mpeg" };
    },
  };
}

describe("TUI speech output", () => {
  it("is opt-in and supports the chat flag or environment setting", () => {
    expect(tuiSpeechOutputEnabled([], {})).toBe(false);
    expect(tuiSpeechOutputEnabled(["--speech-output"], {})).toBe(true);
    expect(tuiSpeechOutputEnabled([], { OMEGA_SPEECH_OUTPUT: "1" })).toBe(true);
    expect(tuiSpeechOutputEnabled([], { OMEGA_SPEECH_OUTPUT: "true" })).toBe(true);
    expect(
      tuiSpeechOutputEnabled(["--speech-output", "--no-speech-output"], {
        OMEGA_SPEECH_OUTPUT: "1",
      }),
    ).toBe(false);
  });

  it("turns a markdown reply into a bounded spoken sentence", () => {
    expect(
      spokenTextForReply(
        "  **Done.** See [the diff](https://example.test). ```ts\nsecret code\n```  ",
      ),
    ).toBe("Done. See the diff. code omitted");
    expect(spokenTextForReply("abcdefghij", 5)).toBe("abcd…");
  });

  it("synthesizes and plays the final reply through the configured provider", async () => {
    const spoken: string[] = [];
    const played: Array<{ readonly audio: Uint8Array; readonly contentType: string }> = [];
    const output = createTuiSpeechOutput({
      args: ["--speech-output"],
      provider: testProvider((text) => spoken.push(text)),
      playAudio: async (audio, contentType) => {
        played.push({ audio, contentType });
      },
    });

    await output.speak("The change is ready.");

    expect(output).toMatchObject({ enabled: true, configured: true });
    expect(spoken).toEqual(["The change is ready."]);
    expect(played).toEqual([{ audio: new Uint8Array([1, 2, 3]), contentType: "audio/mpeg" }]);
  });

  it("hands on what the reply cost and what was said before it plays it", async () => {
    const order: unknown[] = [];
    const output = createTuiSpeechOutput({
      args: ["--speech-output"],
      provider: {
        ...testProvider(() => undefined),
        async synthesize() {
          const usage = { inputTokens: 90, outputTokens: 40, costUsd: 0.0008 };
          return { audio: new Uint8Array([1]), format: "wav", contentType: "audio/wav", model: "gpt-realtime-2.1-mini", usage, spokenText: "Ship it at nine." };
        },
      },
      playAudio: async () => {
        order.push("played");
      },
    });

    await output.speak("Ship it at **five**.", {
      paid: ({ model, usage }) => order.push([model, usage?.costUsd]),
      otherWords: (asked, said) => order.push([asked, said]),
    });

    expect(order).toEqual([["gpt-realtime-2.1-mini", 0.0008], ["Ship it at five.", "Ship it at nine."], "played"]);
  });

  it("tells why it stays silent under a cost limit, with the setting to change", () => {
    const why = (...args: string[]) =>
      createTuiSpeechOutput({ args: ["--speech-output", ...args], env: {} }).silentUnderLimit?.();
    const openai = ["--speech-base-url", "https://api.openai.com/v1"];
    expect(why(...openai)).toContain("with OMEGA_SPEECH_MODEL=gpt-realtime-2.1-mini, or without the limit.");
    expect(why(...openai, "--speech-model", "tts-1")).toContain("with --speech-model gpt-realtime-2.1-mini,");
    expect(why(...openai, "--speech-model", "gpt-realtime-2.1-mini")).toBeUndefined();
  });

  it("asks right before each reply whether it may still be made, also for one that waited", async () => {
    let left = 2;
    const spoken: string[] = [];
    const output = createTuiSpeechOutput({
      args: ["--speech-output"],
      provider: testProvider((text) => {
        spoken.push(text);
        left -= 1;
      }),
      playAudio: async () => undefined,
    });
    await Promise.all(["One.", "Two.", "Three."].map((text) => output.speak(text, { may: () => left > 0 })));
    expect(spoken).toEqual(["One.", "Two."]);
  });

  it.each(["fails", "is stopped"])("counts what a reply cost that %s", async (how) => {
    const usage = { inputTokens: 0, outputTokens: 40, costUsd: 0.0008 };
    const costs: unknown[] = [];
    const output = createTuiSpeechOutput({
      args: ["--speech-output"],
      provider: {
        ...testProvider(() => undefined),
        synthesize: async () => {
          if (how === "is stopped") output.stop();
          throw Object.assign(new Error("over"), { usage, model: "gpt-realtime-2.1-mini" });
        },
      },
      playAudio: async () => undefined,
    });
    const spoken = output.speak("A reply.", { paid: (cost) => costs.push(cost) });
    if (how === "fails") await expect(spoken).rejects.toThrow("over");
    else await spoken;
    expect(costs).toEqual([{ model: "gpt-realtime-2.1-mini", usage }]);
  });

  it("tells of a reply whose voice names no usage, and not of one that was never made", async () => {
    const costs: unknown[] = [];
    let works = true;
    const output = createTuiSpeechOutput({
      args: ["--speech-output"],
      provider: {
        ...testProvider(() => undefined),
        synthesize: () =>
          works
            ? Promise.resolve({ audio: new Uint8Array([1]), format: "wav", contentType: "audio/wav" })
            : Promise.reject(new Error("no connection")),
      },
      playAudio: async () => undefined,
    });
    await output.speak("One.", { paid: (cost) => costs.push(cost) });
    works = false;
    await expect(output.speak("Two.", { paid: (cost) => costs.push(cost) })).rejects.toThrow("no connection");
    expect(costs).toEqual([{ model: "speech" }]);
  });

  it("ends the reply that is spoken, and drops what waits, on a stop", async () => {
    const asked: string[] = [];
    let played = 0;
    const output = createTuiSpeechOutput({
      args: ["--speech-output"],
      provider: {
        ...testProvider(() => undefined),
        synthesize: ({ text, signal }) => {
          asked.push(text);
          if (text !== "First.") return Promise.resolve({ audio: new Uint8Array([1]), format: "wav", contentType: "audio/wav" });
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("stopped")));
          });
        },
      },
      playAudio: async () => {
        played += 1;
      },
    });

    const spoken = [output.speak("First."), output.speak("Second.")];
    await new Promise((resolve) => setTimeout(resolve, 0));
    output.stop();
    await Promise.all(spoken); // a stop is no failure
    expect(asked).toEqual(["First."]);
    expect(played).toBe(0);

    await output.speak("Third.");
    expect(asked).toEqual(["First.", "Third."]);
    expect(played).toBe(1);
  });

  it("stops the sound that is being played", async () => {
    let playing: AbortSignal | undefined;
    const output = createTuiSpeechOutput({
      args: ["--speech-output"],
      provider: testProvider(() => undefined),
      playAudio: (_audio, _type, signal) => {
        playing = signal;
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("killed")));
        });
      },
    });

    const spoken = output.speak("A long answer.");
    await vi.waitFor(() => expect(playing).toBeDefined());
    output.stop();
    await spoken;
    expect(playing?.aborted).toBe(true);
  });

  it("names the place where the voice left the text", () => {
    expect(otherWordsLine("The build is green. Deploy at five, not before.", "The build is green. Deploy at nine, not before.")).toBe(
      'The voice did not read word for word: it said "is green. Deploy at nine, not before." for "is green. Deploy at five, not before.".',
    );
    expect(otherWordsLine("Done.", "Done. Anything else?")).toContain('it said "Done. Anything else?" for "Done."');
    expect(otherWordsLine("Done.", "Done\u001b[31m now")).not.toContain("\u001b");
    expect(otherWordsLine("Done.", " ")).toBe("The voice did not tell what it said, so it may differ from the text.");
  });

  it("does not invoke a provider when speech is disabled", async () => {
    let calls = 0;
    const output = createTuiSpeechOutput({
      provider: testProvider(() => {
        calls += 1;
      }),
      playAudio: async () => undefined,
    });

    await output.speak("Keep this text-only.");

    expect(output).toMatchObject({ enabled: false, configured: false });
    expect(calls).toBe(0);
  });
});

describe("why a reply was not read aloud", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const OPENAI = "https://api.openai.com/v1";
  /** What the chat says after a reply that `answer` kept from being spoken: core's own errors, no made-up ones. */
  async function reason(
    answer: (() => Response) | undefined,
    { address = OPENAI, day = "2026-12-26", env = {}, args = [] }: { address?: string; day?: string; env?: Record<string, string>; args?: string[] } = {},
  ): Promise<string> {
    if (answer !== undefined) vi.stubGlobal("fetch", async () => answer());
    vi.useRealTimers(); // a second fake clock in one test would keep the day of the first
    vi.useFakeTimers({ now: new Date(`${day}T12:00:00Z`), toFake: ["Date"] });
    const output = createTuiSpeechOutput({
      args,
      env: {
        OMEGA_SPEECH_OUTPUT: "1",
        OMEGA_SPEECH_BASE_URL: address,
        OMEGA_SPEECH_API_KEY: "test-key",
        ...env,
      },
      playAudio: async () => undefined,
    });
    const said = await output.speak("Hello.").then(
      () => "spoken",
      (error: unknown) => speechFailureReason(error, output.settings),
    );
    // Nothing that only a program can use, in any of them.
    expect(said).not.toMatch(/createOmega|realtime\.|\bfetch\b|speechModel|baseUrl|omega-speech/u);
    return said;
  }
  const refusal = (status: number, body: string) => () => new Response(body, { status });

  it("names the nearest way on when OpenAI ends the voice", async () => {
    const body = JSON.stringify({ error: { message: "The model does not exist" } });
    for (const day of ["2026-12-26", "2027-01-05"])
      expect(await reason(refusal(404, body), { day })).toBe(
        `OpenAI ends this voice on 6 January 2027, and the voice service refused it now. Set OMEGA_SPEECH_MODEL to ${OPENAI_REALTIME_SPEECH_MODEL} and start Omega again.`,
      );
  });

  it("names the variable of a key that was refused", async () => {
    const body = JSON.stringify({ error: { message: "Incorrect API key provided: test-key" } });
    expect(await reason(refusal(401, body))).toBe(
      "the voice service refused the key in OMEGA_SPEECH_API_KEY.",
    );
    const args = ["--speech-api-key-env", "OUR_VOICE_KEY"];
    expect(await reason(refusal(401, body), { args, env: { OUR_VOICE_KEY: "x" } })).toContain(
      "the key in OUR_VOICE_KEY.",
    );
  });

  it("says the server's status and its own words, shortened", async () => {
    expect(await reason(refusal(500, "oops"))).toBe("the voice service answered with error 500: oops");
    expect(await reason(refusal(503, ""))).toBe("the voice service answered with error 503.");
    const long = await reason(refusal(500, `<html>${"busy ".repeat(400)}</html>`));
    expect(long.length).toBeLessThan(360);
    expect(long).toMatch(/^the voice service answered with error 500: <html>busy .*…$/u);
  });

  it("names a voice that is there when the new model does not have the one that was set", async () => {
    const said = await reason(refusal(404, "gone"), {
      day: "2027-01-07",
      env: { OMEGA_SPEECH_VOICE: "nova" },
    });
    expect(said).toMatch(
      /^OpenAI's new voice service has no voice "nova"\. Set OMEGA_SPEECH_VOICE to one of these and start Omega again: alloy, .* and verse\.$/u,
    );
  });

  it("names the option in place of the variable when it was typed, since the option wins", async () => {
    const args = ["--speech-voice", "nova", "--speech-model=tts-1"];
    expect(await reason(refusal(404, "gone"), { args, day: "2027-01-07" })).toContain(
      'has no voice "nova". Set --speech-voice to one of these and start Omega again: alloy',
    );
    expect(await reason(refusal(404, "gone"), { args })).toContain(
      `Set --speech-model to ${OPENAI_REALTIME_SPEECH_MODEL} and start Omega again.`,
    );
  });

  it("says that the new voice could not be reached or was refused", async () => {
    vi.stubGlobal(
      "WebSocket",
      class extends EventTarget {
        constructor() {
          super();
          setTimeout(() => this.dispatchEvent(new Event("error")), 0);
        }
        close(): void {}
      },
    );
    const said = await reason(refusal(404, "gone"), { day: "2027-01-07" });
    expect(said).toMatch(/^OpenAI's Realtime API refused the connection or it broke off\. Check the API key/u);
  });

  it("says that the server is not there, and that the player is not installed", async () => {
    const server = createServer().listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    expect(await reason(undefined, { address: `http://127.0.0.1:${port}/v1` })).toBe(
      "the voice service cannot be reached. Its address stands in OMEGA_SPEECH_BASE_URL.",
    );
    const missing = Object.assign(new Error("spawn ffplay ENOENT"), { code: "ENOENT", syscall: "spawn ffplay" });
    expect(speechFailureReason(missing)).toBe(
      "the program that plays the sound, ffplay, is not installed on this computer.",
    );
  });
});
