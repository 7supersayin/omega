import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OPENAI_REALTIME_SPEECH_MODEL } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setManagedSettingsSystemPathForTests } from "./chat/managed-settings.js";
import { createTuiSpeechOutput, speechFailureReason } from "./chat/tui/speech-output.js";
import { createServeSpeechProvider } from "./serve-speech-provider.js";
import { speechProviderCommand } from "./speech-provider-command.js";
import { createWebChatServer } from "./web-command.js";

const PROXY = "https://speech.acme.example/v1";
let home = "";
const sent: string[] = [];
/** The model of each request, and those that the server refuses. */
const models: string[] = [];
const unknown = new Set<string>();

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-speech-rules-"));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    sent.push(`${url.hostname} ${url.pathname.split("/").at(-1)}`);
    const body = init?.body;
    const model = String(
      body instanceof FormData ? body.get("model") : JSON.parse(String(body)).model,
    );
    models.push(model);
    if (unknown.has(model)) return new Response("model_not_found", { status: 404 });
    return url.pathname.endsWith("transcriptions")
      ? Response.json({ text: "hello" })
      : new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } });
  });
});
afterEach(() => {
  setManagedSettingsSystemPathForTests(undefined);
  vi.unstubAllGlobals();
  sent.length = 0;
  models.length = 0;
  unknown.clear();
  rmSync(home, { recursive: true, force: true });
});

function rules(settings: object): string {
  const file = path.join(home, "managed-settings.json");
  writeFileSync(file, JSON.stringify(settings));
  setManagedSettingsSystemPathForTests(file);
  return file;
}
const environment = (address: string, more: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  HOME: home,
  OMEGA_HOME: path.join(home, "omega"),
  OMEGA_SPEECH_BASE_URL: address,
  OMEGA_SPEECH_API_KEY: "test-key",
  ...more,
});
/** What a transcription and a spoken text answer: "ok", or the refusal. */
async function uses(address: string, more?: Record<string, string>) {
  const { provider } = createServeSpeechProvider([], environment(address, more))!;
  const said = (use: Promise<unknown>): Promise<string> =>
    use.then(
      () => "ok",
      (error: Error) => error.message,
    );
  return {
    hears: await said(provider.transcribe({ audio: new Uint8Array([1]), mimeType: "audio/wav" })),
    speaks: await said(provider.synthesize({ text: "hello" })),
  };
}

describe("speech under the managed settings", () => {
  it("goes on without rules, and for a company that allows only the gateway and has a speech server of its own", async () => {
    expect(await uses(PROXY)).toEqual({ hears: "ok", speaks: "ok" });
    rules({ auth: { allowedProviders: ["gateway"] } });
    expect(await uses(PROXY)).toEqual({ hears: "ok", speaks: "ok" });
    expect(sent).toHaveLength(4);
  });

  it("sends nothing under a list of providers that does not name it, and says what permits it", async () => {
    const file = rules({ auth: { allowedProviders: ["anthropic"] } });
    const words = `Speech goes to speech.acme.example: to permit that, an administrator adds "gateway" to auth.allowedProviders in ${file}.`;
    for (const answer of Object.values(await uses(PROXY))) expect(answer).toContain(words);
    for (const answer of Object.values(await uses(PROXY, { ANTHROPIC_API_KEY: "test-key" })))
      expect(answer).not.toContain("--backend");
    for (const answer of Object.values(await uses("https://gateway.futureagi.com/v1")))
      expect(answer).toContain("The request would go to Future AGI.");
    expect(sent).toEqual([]);
  });

  it("names what permits a key when only sign-ins are allowed", async () => {
    const file = rules({ auth: { allowedLoginMethods: ["oauth-browser"] } });
    for (const answer of Object.values(await uses(PROXY)))
      expect(answer).toContain(
        `to permit that, an administrator adds "gateway" to auth.allowedLoginMethods in ${file}.`,
      );
    expect(sent).toEqual([]);
  });

  it("sends nothing to the server of a provider that a rule denies", async () => {
    rules({ models: { denylist: ["groq/*"] } });
    for (const answer of Object.values(await uses("https://api.groq.com/openai/v1")))
      expect(answer).toContain('the rules for "groq" hold');
    expect(sent).toEqual([]);
    expect(await uses(PROXY)).toEqual({ hears: "ok", speaks: "ok" });
  });

  it("asks about the model of each use, and the person can name another one", async () => {
    rules({ models: { denylist: ["whisper-*"] } });
    const { hears, speaks } = await uses(PROXY);
    expect(hears).toContain('Model "whisper-1" is blocked');
    expect(hears).toContain("name a permitted model in OMEGA_SPEECH_TRANSCRIBE_MODEL");
    expect(speaks).toBe("ok");
    const other = await uses(PROXY, { OMEGA_SPEECH_TRANSCRIBE_MODEL: "gpt-4o-transcribe" });
    expect(other.hears).toBe("ok");
    // An option wins over its variable, so the refusal names the option when it was typed.
    rules({ models: { denylist: ["whisper-*", "*tts*"] } });
    const args = ["--speech-transcribe-model", "whisper-1", "--speech-model", "tts-1"];
    const { provider } = createServeSpeechProvider(args, environment(PROXY))!;
    const audio = new Uint8Array([1]);
    await expect(provider.transcribe({ audio })).rejects.toThrow(
      "name a permitted model in --speech-transcribe-model",
    );
    await expect(provider.synthesize({ text: "hello" })).rejects.toThrow(
      "name a permitted model in --speech-model",
    );
  });

  it("names exactly what a list of models has to get", async () => {
    const file = rules({ models: { allowlist: ["claude-*"] } });
    const { hears, speaks } = await uses(PROXY);
    expect(hears).toContain(
      `an administrator adds "gateway/whisper-1" to models.allowlist in ${file}.`,
    );
    expect(speaks).toContain('adds "gateway/gpt-4o-mini-tts" to models.allowlist');
    expect(sent).toEqual([]);
    rules({ models: { allowlist: ["claude-*", "gateway/whisper-1", "gateway/gpt-4o-mini-tts"] } });
    expect(await uses(PROXY)).toEqual({ hears: "ok", speaks: "ok" });
  });

  it("is allowed again by the settings that the upgrade note names", async () => {
    const OPENAI = "https://api.openai.com/v1";
    const heard = "gateway/gpt-transcribe";
    const spoken = "gateway/gpt-4o-mini-tts";
    const steps: [refuses: object, allows: object][] = [
      [
        { auth: { allowedProviders: ["anthropic"] } },
        { auth: { allowedProviders: ["anthropic", "gateway"] } },
      ],
      [
        { auth: { allowedLoginMethods: ["oauth-browser"] } },
        { auth: { allowedLoginMethods: ["oauth-browser", "gateway"] } },
      ],
      [
        { auth: { forceLoginMethod: "oauth-browser" } },
        { auth: { allowedLoginMethods: ["oauth-browser", "gateway"] } },
      ],
      [
        { models: { allowlist: ["claude-*"] } },
        { models: { allowlist: ["claude-*", heard, spoken] } },
      ],
      [{ models: { denylist: ["openai/*"] } }, { models: { denylist: ["groq/*"] } }],
    ];
    for (const [refuses, allows] of steps) {
      rules(refuses);
      const refused = await uses(OPENAI);
      expect(refused.hears, JSON.stringify(refuses)).not.toBe("ok");
      expect(refused.speaks, JSON.stringify(refuses)).not.toBe("ok");
      expect(sent).toEqual([]);
      rules(allows);
      expect(await uses(OPENAI), JSON.stringify(allows)).toEqual({ hears: "ok", speaks: "ok" });
      expect(sent.splice(0)).toHaveLength(2);
      expect(models.splice(0)).toEqual(["gpt-transcribe", "gpt-4o-mini-tts"]);
    }

    // The voice after the one that OpenAI ends has to be in the list too.
    const connections: string[] = [];
    class Socket {
      constructor(url: string) {
        connections.push(url);
        throw new Error("a connection was opened");
      }
    }
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("fetch", async () => new Response("model_not_found", { status: 404 }));
    vi.useFakeTimers({ now: new Date("2027-01-07T00:00:00Z"), toFake: ["Date"] });
    try {
      const next = `gateway/${OPENAI_REALTIME_SPEECH_MODEL}`;
      rules({ models: { allowlist: [heard, spoken] } });
      expect((await uses(OPENAI)).speaks).toContain(`adds "${next}" to models.allowlist`);
      expect(connections).toEqual([]);
      rules({ models: { allowlist: [heard, spoken, next] } });
      expect((await uses(OPENAI)).speaks).not.toContain("blocked");
      expect(connections).toHaveLength(1);
      expect(connections[0]).toContain(`model=${OPENAI_REALTIME_SPEECH_MODEL}`);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks about the model that goes out at OpenAI's own server, and sends no other one", async () => {
    const hears = async (
      settings: object | undefined,
      address = "https://eu.api.openai.com/v1",
    ) => {
      models.length = 0;
      if (settings === undefined) setManagedSettingsSystemPathForTests(undefined);
      else rules(settings);
      const { provider } = createServeSpeechProvider([], environment(address))!;
      const said = await provider
        .transcribe({ audio: new Uint8Array([1]), mimeType: "audio/wav" })
        .then(
          () => "ok",
          (error: Error) => error.message,
        );
      return { said, models: [...models] };
    };
    const [newer, older] = ["gateway/gpt-transcribe", "gateway/whisper-1"];
    unknown.add("gpt-transcribe"); // OpenAI refuses the newer one, so core asks for the older one, if that is permitted
    for (const settings of [undefined, { models: { allowlist: [newer, older] } }])
      expect(await hears(settings)).toEqual({
        said: "ok",
        models: ["gpt-transcribe", "whisper-1"],
      });
    for (const settings of [
      { models: { allowlist: [newer] } },
      { models: { denylist: ["whisper-*"] } },
    ]) {
      const { said, models: asked } = await hears(settings);
      expect(said).toContain("404 model_not_found");
      expect(asked).toEqual(["gpt-transcribe"]);
    }
    for (const settings of [
      { models: { allowlist: [older] } },
      { models: { denylist: ["gpt-transcribe"] } },
    ])
      expect(await hears(settings)).toEqual({ said: "ok", models: ["whisper-1"] });
    const neither = await hears({ models: { allowlist: ["claude-*"] } });
    expect(neither.said).toContain(`adds "${newer}" to models.allowlist`);
    expect(neither.models).toEqual([]);
    // Another server is asked for whisper-1 only.
    expect(await hears({ models: { allowlist: [older] } }, PROXY)).toEqual({
      said: "ok",
      models: ["whisper-1"],
    });
    expect((await hears({ models: { allowlist: [newer] } }, PROXY)).models).toEqual([]);
  });

  it("sends nothing while the managed settings cannot be read, and says that", async () => {
    writeFileSync(rules({}), "{");
    for (const answer of Object.values(await uses(PROXY))) {
      expect(answer).toContain("Speech at speech.acme.example is blocked because managed settings");
      expect(answer).not.toContain("models.allowlist");
    }
    expect(sent).toEqual([]);
  });

  it("asks the rules as they are at each use", async () => {
    const { provider } = createServeSpeechProvider([], environment(PROXY))!;
    await provider.synthesize({ text: "hello" });
    rules({ models: { denylist: ["*tts*"] } });
    await expect(provider.synthesize({ text: "hello" })).rejects.toThrow("is blocked");
    expect(sent).toHaveLength(1);
  });

  it("goes on with a permitted voice of OpenAI where only the one that comes after it is forbidden", async () => {
    rules({ models: { denylist: [OPENAI_REALTIME_SPEECH_MODEL] } });
    expect(await uses("https://api.openai.com/v1")).toEqual({ hears: "ok", speaks: "ok" });
    expect(new Set(sent)).toEqual(
      new Set(["api.openai.com transcriptions", "api.openai.com speech"]),
    );
  });

  it("names the rule when OpenAI has ended the voice and the one after it is forbidden", async () => {
    const connections: string[] = [];
    class Socket {
      constructor(url: string) {
        connections.push(url);
        throw new Error("a connection was opened");
      }
    }
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("fetch", async () => new Response("model_not_found", { status: 404 }));
    vi.useFakeTimers({ now: new Date("2027-01-07T00:00:00Z"), toFake: ["Date"] });
    try {
      const OPENAI = "https://api.openai.com/v1";
      rules({ models: { denylist: [OPENAI_REALTIME_SPEECH_MODEL] } });
      const { speaks } = await uses(OPENAI);
      expect(speaks).toMatch(/^OpenAI has ended its voice model gpt-4o-mini-tts\. Blocked by /u);
      expect(speaks).toContain(`Model "${OPENAI_REALTIME_SPEECH_MODEL}" is blocked`);
      expect(speaks).toContain("name a permitted model in OMEGA_SPEECH_MODEL");
      const { provider } = createServeSpeechProvider([], environment(OPENAI))!;
      const refused: unknown = await provider.synthesize({ text: "hello" }).catch((error) => error);
      expect((refused as Error).cause).toMatchObject({ message: expect.stringContaining("404") });
      expect(speechFailureReason(refused)).toBe(speaks); // the whole of it, and nothing for a program
      expect(speaks).toContain("ask your administrator");
      expect(connections).toEqual([]);
      vi.setSystemTime(new Date("2027-01-05T00:00:00Z")); // still served, so the 404 has another cause
      const before = (await uses(OPENAI)).speaks;
      expect(before).toContain("404 model_not_found");
      expect(before).not.toContain("is blocked");
      vi.setSystemTime(new Date("2027-01-07T00:00:00Z"));

      // Another model of the Realtime API is asked about by its own name.
      const other = await uses(OPENAI, { OMEGA_SPEECH_MODEL: "gpt-realtime-2.1" });
      expect(other.speaks).not.toContain("blocked");
      expect(connections).toHaveLength(1);
      expect(connections[0]).toContain("model=gpt-realtime-2.1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the chat says why a reply was not spoken", async () => {
    rules({ auth: { allowedProviders: ["anthropic"] } });
    const output = createTuiSpeechOutput({
      env: environment(PROXY, { OMEGA_SPEECH_OUTPUT: "1" }),
      playAudio: async () => undefined,
    });
    expect(output).toMatchObject({ enabled: true, configured: true });
    await expect(output.speak("hello")).rejects.toThrow('adds "gateway" to auth.allowedProviders');
    expect(sent).toEqual([]);
  });

  it("names what permits it at the end of a long refusal, in the chat, on the web page and in the check", async () => {
    const many = Array.from({ length: 30 }, (_, at) => `provider-of-the-company-${at}`);
    const file = rules({ auth: { allowedProviders: many } });
    const wayOut = `an administrator adds "gateway" to auth.allowedProviders in ${file}.`;
    const { provider } = createServeSpeechProvider([], environment(PROXY))!;
    const refused: unknown = await provider.synthesize({ text: "hello" }).catch((error) => error);
    expect(speechFailureReason(refused)).toContain(wayOut);

    vi.stubEnv("OMEGA_HOME", path.join(home, "omega"));
    const page = await createWebChatServer({
      backend: "echo",
      speechProvider: provider,
      env: environment(PROXY),
    });
    vi.unstubAllGlobals(); // the page of this computer is asked for real
    try {
      const answer = await fetch(`${page.url}/api/speech/transcribe`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: page.cookie },
        body: JSON.stringify({ audio: "data:audio/wav;base64,AQID" }),
      });
      expect(((await answer.json()) as { error: string }).error).toContain(wayOut);
    } finally {
      await page.close();
      vi.unstubAllEnvs();
    }

    let said = "";
    const stdout = { write: (text: string) => ((said += text), true) };
    const check = { stdout, env: environment(PROXY) } as never;
    await speechProviderCommand(["check", "--live-smoke"], check);
    expect(said).toContain("Failed gates: live_synthesis_smoke\nBlocked by managed settings: ");
    expect(said).toContain(wayOut);
    said = "";
    writeFileSync(file, "{");
    await speechProviderCommand(["check", "--live-smoke"], check);
    expect(said).toContain("Speech at speech.acme.example is blocked because managed settings");
  });
});
