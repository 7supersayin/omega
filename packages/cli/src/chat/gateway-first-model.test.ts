import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VENDOR_PROFILES } from "../connect/vendor-metadata.js";
import {
  askGatewayForFirst,
  askGatewayOnce,
  firstOfListed,
  gatewayBeginsWith,
  priceInWords,
} from "./gateway-first-model.js";
import { resolveGatewayDefault } from "./previous-default-model.js";

const OPENAI = VENDOR_PROFILES.openai.defaultModel;
const ANTHROPIC = VENDOR_PROFILES.anthropic.defaultModel;
const GOOGLE = VENDOR_PROFILES.google.defaultModel;
const GATEWAY = "https://gateway.example";

let home: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "gateway-first-"));
  env = { HOME: home, OMEGA_HOME: path.join(home, ".omega") };
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const rows = (...ids: readonly string[]) =>
  ids.map((id) => ({ id, provider: id.includes("/") ? id.slice(0, id.indexOf("/")) : "gateway" }));
const answers = (ids: readonly string[], status = 200) =>
  vi.fn(
    async () =>
      new Response(JSON.stringify({ object: "list", data: ids.map((id) => ({ id })) }), { status }),
  );
const startsWith = (isChat = true) =>
  resolveGatewayDefault(
    { ...env, OMEGA_MODEL_BASE_URL: `${GATEWAY}/v1` },
    () => undefined,
    (id) => ({ id }) as never,
    isChat,
  ).model;
const ask = (fetchImpl: ReturnType<typeof answers>) => ({
  gatewayUrl: GATEWAY,
  accessToken: "made-up",
  env,
  fetchImpl: fetchImpl as unknown as typeof fetch,
});

describe("the model a gateway begins with", () => {
  it.each([
    [
      "OpenAI's default, before the others",
      [`google/${GOOGLE}`, `anthropic/${ANTHROPIC}`, `openai/${OPENAI}`],
      `openai/${OPENAI}`,
    ],
    [
      "Anthropic's, when OpenAI's is not listed",
      ["openai/gpt-4o", `google/${GOOGLE}`, `anthropic/${ANTHROPIC}`],
      `anthropic/${ANTHROPIC}`,
    ],
    [
      "Google's, when only that one is listed",
      ["openai/gpt-4o", `gemini/${GOOGLE}`],
      `gemini/${GOOGLE}`,
    ],
    ["an id that the gateway writes without a company", ["gpt-4o", ANTHROPIC], ANTHROPIC],
  ])("is %s", (_what, listed, first) => {
    expect(firstOfListed(rows(...listed), env)?.id).toBe(first);
  });

  it("is none that only looks like one of them", () => {
    const like = [
      `openai/${OPENAI}-mini`,
      `azure/${OPENAI}`,
      `team/openai/${OPENAI}`,
      "openai/gpt-99",
    ];
    expect(firstOfListed(rows(...like), env)).toBeUndefined();
  });

  it("is what every later start takes, without asking again", async () => {
    const before = startsWith();
    const fetchImpl = answers(["openai/gpt-4o", `anthropic/${ANTHROPIC}`]);
    expect((await askGatewayForFirst(ask(fetchImpl)))?.id).toBe(`anthropic/${ANTHROPIC}`);
    expect(startsWith()).toBe(`anthropic/${ANTHROPIC}`);
    expect(startsWith(false)).toBe(`anthropic/${ANTHROPIC}`); // a script too: somebody signed in with it
    expect(gatewayBeginsWith("https://another.example", env, true)).toBeUndefined();
    await askGatewayOnce(ask(fetchImpl));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // The next sign-in asks anew, and with a list that has none of them all is as it was.
    expect(await askGatewayForFirst(ask(answers(["openai/gpt-4o"])))).toBeUndefined();
    expect(startsWith()).toBe(before);
  });

  it("stays as it was when the list has none of them, which is asked once, or when the gateway does not answer", async () => {
    const before = startsWith();
    const none = answers(["openai/gpt-4o", "mistral/large"]);
    await askGatewayOnce(ask(none));
    await askGatewayOnce(ask(none));
    expect(none).toHaveBeenCalledTimes(1);
    expect(startsWith()).toBe(before);

    env = { ...env, OMEGA_HOME: path.join(home, "other") };
    const away = answers([], 503);
    await askGatewayOnce(ask(away));
    await askGatewayOnce(ask(away));
    expect(away).toHaveBeenCalledTimes(2);
    expect(startsWith()).toBe(before);
  });

  it("has its price in words, where the gateway names it", () => {
    const [row] = rows(`openai/${OPENAI}`);
    expect(priceInWords(row!)).toBeUndefined();
    expect(priceInWords({ ...row!, pricing: { inputPerM: 1.25, outputPerM: 10 } })).toBe(
      "$1.25 in, $10 out for a million tokens",
    );
  });
});
