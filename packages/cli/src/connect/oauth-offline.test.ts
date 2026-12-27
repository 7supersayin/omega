/** A sign-in on a screen goes on by itself after the network was away. A command at a terminal ends, as before. */
import { expect, it } from "vitest";
import { runDeviceCodeLogin, runOAuthLogin } from "./oauth-flow.js";
import type { ConnectOAuthProviderConfig } from "./providers.js";
import type { SignInCard } from "./sign-in-card.js";

const PROVIDER = {
  vendor: "example",
  label: "Example",
  authorizeUrl: "https://auth.example/authorize",
  tokenUrl: "https://auth.example/token",
  deviceAuthorizationUrl: "https://auth.example/device",
  clientId: "made-up",
  scopes: [],
} as unknown as ConnectOAuthProviderConfig;

/** The first `times` requests reach nobody. */
function network(times: number) {
  let asked = 0;
  const fetch = async (url: string | URL | Request): Promise<Response> => {
    asked += 1;
    if (asked <= times)
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("getaddrinfo EAI_AGAIN"), { code: "EAI_AGAIN" }),
      });
    return String(url).endsWith("/device")
      ? Response.json({
          device_code: "d",
          user_code: "ABCD-EFGH",
          verification_uri: "https://auth.example/activate",
          expires_in: 900,
          interval: 1,
        })
      : Response.json({ access_token: "made-up-token", expires_in: 3600, token_type: "Bearer" });
  };
  return { fetch: fetch as unknown as typeof globalThis.fetch, asked: () => asked };
}
function card() {
  const waits: boolean[] = [];
  const codes: string[] = [];
  const shown: SignInCard = {
    page: () => undefined,
    again: () => undefined,
    browser: () => undefined,
    code: ({ userCode }) => void codes.push(userCode),
    offline: (next) => void waits.push(next !== undefined),
  };
  return { shown, waits, codes };
}
const browser = (fetch: typeof globalThis.fetch, shown?: SignInCard) =>
  runOAuthLogin({
    provider: PROVIDER,
    fetch,
    openBrowser: async () => true,
    autoCallback: (page: string) => ({
      code: "c",
      state: new URL(page).searchParams.get("state")!,
    }),
    ...(shown === undefined ? {} : { card: shown }),
  } as Parameters<typeof runOAuthLogin>[0]);

it("the code that the browser brought is sent again until somebody is reached", async () => {
  const { shown, waits } = card();
  const { fetch, asked } = network(1);
  expect((await browser(fetch, shown)).accessToken).toBeDefined();
  expect([asked(), waits]).toEqual([2, [true, false]]);
}, 15_000);

it("the code for another device comes once the network is there", async () => {
  const { shown, waits, codes } = card();
  const { fetch } = network(1);
  await runDeviceCodeLogin({ provider: PROVIDER, fetch, card: shown });
  expect([waits, codes]).toEqual([[true, false], ["ABCD-EFGH"]]);
}, 15_000);

it("without a screen of its own the sign-in ends at once, as before", async () => {
  const { fetch, asked } = network(1);
  await expect(browser(fetch)).rejects.toThrow("fetch failed");
  expect(asked()).toBe(1);
});
