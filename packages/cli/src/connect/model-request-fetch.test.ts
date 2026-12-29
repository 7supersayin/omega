// Node's own fetch gives a service 300 seconds to send its headers. A model may think for longer, on a sign-in route as on one with a key.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveConnectBackend } from "./backend.js";
import { modelRequestFetch } from "./model-request-fetch.js";
import { RedactedSecret } from "./redacted-secret.js";
import { OmegaConnectStore, type ConnectVendor } from "./store.js";

let home: string;
beforeEach(async () => void (home = await mkdtemp(path.join(tmpdir(), "omega-model-request-"))));
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

type Dispatch = { dispatch(options: object, handler: object): boolean };
type Sent = {
  readonly url: string;
  readonly authorization: string | null;
  readonly dispatcher: Dispatch | undefined;
};

/** Every request that leaves through the process's own fetch, each answered with a refusal. */
function requests(): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit & { dispatcher?: Dispatch }) => {
      const url = input instanceof Request ? input.url : String(input);
      sent.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
        dispatcher: init?.dispatcher,
      });
      return Response.json({ error: { message: "no" } }, { status: 400 });
    },
  );
  return sent;
}

/** The limits of silence that a request goes out with. */
function limits(dispatcher: Dispatch | undefined): object | undefined {
  let seen: object | undefined;
  const key = Symbol.for("undici.globalDispatcher.1");
  const slot = globalThis as unknown as Record<symbol, unknown>;
  void new Headers();
  const own = slot[key];
  slot[key] = { dispatch: (options: object) => ((seen = options), true) };
  try {
    dispatcher?.dispatch({ path: "/" }, {});
  } finally {
    slot[key] = own;
  }
  return seen;
}

it.each(["openai", "xai"] as const)(
  "a model that a person signed in to at %s has 15 minutes to send its headers",
  async (vendor: ConnectVendor) => {
    const store = new OmegaConnectStore({ dir: home });
    await store.setCredential({
      vendor,
      authMode: "oauth",
      source: "login",
      secret: new RedactedSecret("fixture-token", vendor),
      expiresAt: Date.now() + 86_400_000,
      meta: { chatgptAccountId: "acct_fixture" },
    });
    const sent = requests();
    const resolved = await resolveConnectBackend({ vendor, store, env: { OMEGA_HOME: home } });
    if (!resolved.ok) throw new Error(resolved.reason);
    const ask = async () => {
      const request = {
        agent: { id: "a", name: "a", instructions: "" },
        messages: [{ role: "user", content: "Hello" }],
        tools: [],
      };
      for await (const _event of resolved.provider.stream!(request as never)) void _event;
    };
    await expect(ask()).rejects.toThrow();
    const asked = sent.filter(({ authorization }) => authorization === "Bearer fixture-token");
    expect(asked.length).toBeGreaterThan(0);
    for (const { dispatcher } of asked)
      expect(limits(dispatcher)).toMatchObject({ headersTimeout: 900_000, bodyTimeout: 900_000 });
  },
);

it("a caller's own fetch is taken as it is", () => {
  const own = (async () => new Response()) as typeof fetch;
  expect(modelRequestFetch(own)).toBe(own);
});
