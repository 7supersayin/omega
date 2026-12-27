import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadModelRegistry,
  setModelRegistryProjectRoot,
} from "../../connect/model-registry-overlay.js";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { isFreeVoice, silentUnderLimit, spokenCostUsd, type SpokenVoice } from "./voice-cost.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-voice-cost-"));
  vi.stubEnv("OMEGA_HOME", home);
});
afterEach(() => {
  setModelRegistryProjectRoot(undefined);
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const voice = (address: string, model: string, modelSetting = "--speech-model"): SpokenVoice => ({
  address,
  model,
  modelSetting,
});
const OPENAI = "https://api.openai.com/v1";
const HERE = "http://127.0.0.1:8880/v1";
const free = { input: 0, output: 0 };
const file = (address: string, pricing?: object, model = "kokoro", provider = "my-voice") => ({
  version: 1,
  providers: { [provider]: { kind: "openai-compatible", baseUrl: address } },
  ...(pricing === undefined ? {} : { models: [{ id: model, provider, pricing }] }),
});
const write = (folder: string, content: object) => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "models.json"), JSON.stringify(content));
};

describe("a voice in a chat with a cost limit", () => {
  it("speaks when its price is known", () => {
    expect(silentUnderLimit(voice(OPENAI, "gpt-realtime-2.1-mini"), {})).toBeUndefined();
  });

  it.each([
    [
      voice(OPENAI, "gpt-4o-mini-tts"),
      "Omega does not know what gpt-4o-mini-tts costs. To hear replies, start Omega again with --speech-model gpt-realtime-2.1-mini, or without the limit.",
    ],
    [
      voice(OPENAI, "tts-1", "OMEGA_SPEECH_MODEL"),
      "Omega does not know what tts-1 costs. To hear replies, start Omega again with OMEGA_SPEECH_MODEL=gpt-realtime-2.1-mini, or without the limit.",
    ],
    [
      voice("https://tts.example.com/v1", "gpt-realtime-2.1-mini"),
      "the voice at tts.example.com does not tell what it costs. To hear replies, start Omega again without the limit.",
    ],
    [
      voice("http://192.168.1.20:8880/v1", "kokoro"),
      "the voice at 192.168.1.20:8880 does not tell what it costs. To hear replies, start Omega again without the limit.",
    ],
    [
      voice("https://192.168.1.20:8880/v1", "kokoro"),
      "the voice at 192.168.1.20:8880 does not tell what it costs. To hear replies, start Omega again without the limit. Or, if it costs nothing, say so once: omega providers add --openai-compatible https://192.168.1.20:8880/v1 --id my-voice --keyless, then omega models add kokoro --provider my-voice --input-price 0 --output-price 0",
    ],
    [
      voice(HERE, "kokoro"),
      "the voice at 127.0.0.1:8880 does not tell what it costs. To hear replies, start Omega again without the limit. Or, if it costs nothing, say so once: omega providers add --openai-compatible http://127.0.0.1:8880/v1 --id my-voice --keyless, then omega models add kokoro --provider my-voice --input-price 0 --output-price 0",
    ],
  ])("is silent, and the chat says why and what to do", (silent, why) => {
    expect(silentUnderLimit(silent, {})).toBe(
      `Not read aloud: this chat has a cost limit, and ${why}`,
    );
  });

  it("speaks once the person said that it costs nothing, without a new start", () => {
    write(home, file("http://localhost:8880/v1", undefined, "kokoro", "sound"));
    expect(silentUnderLimit(voice(HERE, "kokoro"), {})).toMatch(
      /say so once: omega models add kokoro --provider sound --input-price 0 --output-price 0$/u,
    );
    write(home, file("http://localhost:8880/v1", free, "kokoro", "sound"));
    expect(silentUnderLimit(voice(HERE, "kokoro"), {})).toBeUndefined();
  });

  it("speaks with a Realtime voice whose price the person named, and counts it", () => {
    const newer = voice(OPENAI, "gpt-realtime-9");
    expect(silentUnderLimit(newer, {})).toBe(
      "Not read aloud: this chat has a cost limit, and Omega does not know what gpt-realtime-9 costs. To hear replies, name its price in dollars for a million tokens, the output price for sound: omega models add gpt-realtime-9 --provider openai --input-price <n> --output-price <n>. Or start Omega again with --speech-model gpt-realtime-2.1-mini, or without the limit.",
    );
    const usage = { inputTokens: 1_000, outputTokens: 1_000 };
    expect(spokenCostUsd("gpt-realtime-9", usage)).toBeUndefined();
    const price = (id: string) => ({ id, provider: "openai", pricing: { input: 1, output: 30 } });
    write(home, { version: 1, models: [price("gpt-realtime-9"), price("tts-1")] });
    expect(silentUnderLimit(newer, {})).toBeUndefined();
    expect(spokenCostUsd("gpt-realtime-9", usage)).toBeCloseTo(0.031, 9);
    // This one tells no tokens, so a price would count nothing.
    expect(silentUnderLimit(voice(OPENAI, "tts-1"), {})).toContain("tts-1");
  });

  it.each([
    ["another model", file(HERE, free, "other")],
    ["another port", file("http://127.0.0.1:8881/v1", free)],
    ["another server", file("https://tts.example.com/v1", free)],
    ["a price above 0", file(HERE, { input: 0, output: 0.1 })],
    ["no price", file(HERE)],
  ])("is not free by %s", (_what, content) => {
    write(home, content);
    expect(loadModelRegistry().errors).toEqual([]);
    expect(isFreeVoice(voice(HERE, "kokoro"))).toBe(false);
  });

  it("is not free because a trusted project says so", () => {
    const project = path.join(home, "project");
    write(path.join(project, ".omega"), file(HERE, free));
    recordDirectoryTrustDecision({
      workspaceRoot: project,
      decision: "trusted",
      sessionId: "test",
      env: process.env,
    });
    setModelRegistryProjectRoot(project);
    expect(loadModelRegistry().models).toHaveLength(1);
    expect(isFreeVoice(voice(HERE, "kokoro"))).toBe(false);
  });
});
