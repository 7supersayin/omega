import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VENDOR_PROFILES } from "../connect/vendor-metadata.js";
import { resolveChatBackend } from "./backend-resolution.js";
import { modelSaid } from "./model-name.js";

// A person who never chose a model gets the vendor's new default and reads one line about it, once, in a chat.
describe("the new-default notice", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "omega-default-notice-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  const OPENAI = VENDOR_PROFILES.openai.defaultModel;
  const noticeFile = () => path.join(home, "default-model-notices.json");
  /** What a chat turn of 1.9.0 leaves behind. */
  const usedBefore = (...models: readonly string[]) => {
    mkdirSync(path.join(home, "trajectories"));
    writeFileSync(
      path.join(home, "trajectories", "trajectories.jsonl"),
      models.map((model) => `${JSON.stringify({ goal: "hello", model })}\n`).join(""),
    );
  };
  const start = async (args: readonly string[], env: Record<string, string> = {}, chat = true) => {
    const lines: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(
      (text) => (lines.push(String(text)), true),
    );
    const resolved = await resolveChatBackend(
      {
        env: {
          OMEGA_HOME: home,
          OPENAI_API_KEY: "sk-test",
          GOOGLE_API_KEY: "test",
          DEEPSEEK_API_KEY: "test",
          ...env,
        } as NodeJS.ProcessEnv,
      },
      args,
      chat ? { onNotice: (line) => void lines.push(line) } : undefined,
    );
    vi.restoreAllMocks();
    return { model: resolved.ok ? resolved.model : resolved.message, lines };
  };

  it("tells a person who used 1.9.0 once, in a chat and never in a script", async () => {
    usedBefore("gpt-5.6", "gpt-4o");
    expect(await start(["--backend", "openai"], {}, false)).toEqual({ model: OPENAI, lines: [] });
    expect(await start(["--backend", "openai"])).toEqual({
      model: OPENAI,
      lines: [
        `Omega's default for OpenAI is now ${modelSaid(OPENAI)}; keep gpt-4o with /model gpt-4o`,
      ],
    });
    expect(await start(["--backend", "openai"])).toEqual({ model: OPENAI, lines: [] });
  });

  it("does not offer an old default that has ended", async () => {
    usedBefore("deepseek-chat");
    const { defaultModel, label } = VENDOR_PROFILES.deepseek;
    expect((await start(["--backend", "deepseek"])).lines).toEqual([
      `Omega's default for ${label} is now ${modelSaid(defaultModel)}; /model changes it`,
    ]);
  });

  it("says nothing to a new person, or when the default is the one of 1.9.0", async () => {
    expect(await start(["--backend", "openai"], {}, false)).toEqual({ model: OPENAI, lines: [] });
    usedBefore(OPENAI); // the turn above
    expect((await start(["--backend", "openai"])).lines).toEqual([]);
    expect((await start(["--backend", "google"])).lines).toEqual([]);
  });

  it("says nothing to a new person whose first chat connected an account, only to who had the earlier default", async () => {
    const env = { ANTHROPIC_API_KEY: "sk-ant-test" };
    usedBefore("claude-opus-5-6"); // nothing is remembered: the account came into a chat that was open
    expect((await start(["--backend", "anthropic"], env)).lines).toEqual([]);
    rmSync(home, { recursive: true, force: true });
    mkdirSync(home);
    usedBefore("claude-opus-5-5");
    expect((await start(["--backend", "anthropic"], env)).lines).toEqual([
      "Omega's default for Anthropic (Claude) is now Opus 5.6; keep Opus 5.5 with /model claude-opus-5-5",
    ]);
  });

  it("a person who chose a model keeps it and reads nothing", async () => {
    usedBefore("gpt-4o");
    expect(await start(["--backend", "openai", "--model", "gpt-4o"])).toEqual({
      model: "gpt-4o",
      lines: [],
    });
    expect(await start(["--backend", "openai"], { OMEGA_OPENAI_MODEL: "gpt-4o" })).toEqual({
      model: "gpt-4o",
      lines: [],
    });
  });

  it("speaks again when the default moves on, and survives a damaged or unwritable notice file", async () => {
    writeFileSync(noticeFile(), JSON.stringify({ openai: "an-older-default", anthropic: "kept" }));
    expect((await start(["--backend", "openai"])).lines).toEqual([
      `Omega's default for OpenAI is now ${modelSaid(OPENAI)}; /model changes it`,
    ]);
    expect(JSON.parse(readFileSync(noticeFile(), "utf8"))).toEqual({
      openai: OPENAI,
      anthropic: "kept",
    });
    writeFileSync(noticeFile(), "not json");
    expect((await start(["--backend", "openai"])).model).toBe(OPENAI);
    rmSync(noticeFile());
    mkdirSync(noticeFile()); // a directory in its place can be neither read nor replaced
    expect((await start(["--backend", "openai"])).model).toBe(OPENAI);
  });
});
