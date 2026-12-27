/** A sign-in on a card: the address and the code come as values, nothing is printed, and a paste is asked for until it is right. */
import { describe, expect, it, vi } from "vitest";
import { runCodePasteLogin, runDeviceCodeLogin } from "./oauth-flow.js";
import { CONNECT_OAUTH_PROVIDERS } from "./providers.js";
import type { SignInCard } from "./sign-in-card.js";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const card = () => ({ page: vi.fn(), again: vi.fn(), code: vi.fn() }) satisfies SignInCard;
const claude = CONNECT_OAUTH_PROVIDERS.anthropic!;

describe("a pasted code on a card", () => {
  it("asks again for an older sign-in and for a code that the company does not know, and takes the right one", async () => {
    const shown = card();
    const log = vi.fn();
    const known = "right-code";
    const pasted = [
      "code#older-state",
      "https://example.invalid/callback?state=older-state&code=x",
      "wrong-code",
      ` "${known}" `,
    ];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) =>
      String(init?.body).includes(known)
        ? json(200, { access_token: "token-1", expires_in: 60 })
        : json(400, { error: "invalid_grant" }),
    );
    const result = await runCodePasteLogin({
      provider: claude,
      card: shown,
      log,
      prompt: async () => pasted.shift()!,
      fetch: fetchImpl as unknown as typeof fetch,
    });
    expect(result.accessToken.reveal()).toBe("token-1");
    expect(shown.page).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^https:\/\/\S+$/u));
    expect(shown.again.mock.calls.map(([why]) => why)).toEqual(["old", "old", "refused"]);
    expect(log).not.toHaveBeenCalled();
  });

  it("an empty answer ends it: that is the stop", async () => {
    const fetchImpl = vi.fn();
    await expect(
      runCodePasteLogin({
        provider: claude,
        card: card(),
        prompt: async () => "",
        fetch: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/no code pasted/u);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("without a card a code that the company does not know ends the sign-in, as before", async () => {
    const prompt = vi.fn(async () => "wrong-code");
    await expect(
      runCodePasteLogin({
        provider: claude,
        prompt,
        fetch: (async () => json(400, { error: "invalid_grant" })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow();
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("an address without a token asks for the whole one, where the browser ends on the token itself", async () => {
    const shown = card();
    const stop = new AbortController();
    const pasted = ["https://example.invalid/nothing", ""];
    await expect(
      runCodePasteLogin({
        provider: CONNECT_OAUTH_PROVIDERS.digitalocean!,
        card: shown,
        signal: stop.signal,
        prompt: async () => pasted.shift()!,
      }),
    ).rejects.toThrow(/no address pasted/u);
    expect(shown.again).toHaveBeenCalledExactlyOnceWith("not-whole");
  });
});

it("a code for another device goes to the card, and no line is printed", async () => {
  const shown = card();
  const log = vi.fn();
  const answers = [
    json(200, {
      device_code: "d",
      user_code: "ABCD-EFGH",
      verification_uri: "https://github.com/login/device",
      expires_in: 900,
      interval: 1,
    }),
    json(200, { access_token: "token-2" }),
  ];
  await runDeviceCodeLogin({
    provider: CONNECT_OAUTH_PROVIDERS["github-copilot"]!,
    card: shown,
    log,
    sleep: async () => undefined,
    fetch: (async () => answers.shift()!) as unknown as typeof fetch,
  });
  expect(shown.code).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ userCode: "ABCD-EFGH", expiresIn: 900 }),
  );
  expect(log).not.toHaveBeenCalled();
});
