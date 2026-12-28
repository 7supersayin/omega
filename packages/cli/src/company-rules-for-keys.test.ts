import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { render } from "ink-testing-library";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeCliCommand } from "./auth/cli-commands.js";
import { loginCommand } from "./auth-command.js";
import { setManagedSettingsSystemPathForTests } from "./chat/managed-settings.js";
import { ChatApp } from "./chat/tui/App.js";
import { createLiveTuiController } from "./chat/tui/live-controller.js";
import { formatModelListRefresh, refreshModelList } from "./connect/model-list-refresh.js";
import { runDoctorCommand } from "./doctor/doctor-command.js";
import { saveGatewayAuth } from "./gateway-auth-store.js";
import {
  gatewayCreditsCommand,
  gatewayLoginCommand,
  gatewayWhoamiCommand,
  runCliLogoutCommand,
} from "./gateway-cli-commands.js";
import { fetchGatewayModels, searchGatewayTools } from "./gateway-client.js";
import { ModelPolicyRefusedError } from "./model-policy.js";
import { OmegaProviderStore } from "./providers/provider-store.js";
import { providersCommand } from "./providers/providers-command.js";

/** Commands that send a key and no model request, under the company's rules about sign-ins: a key they forbid is not sent. */
vi.setConfig({ testTimeout: 30_000 }); // omega doctor looks at the whole set-up

const KEY = ["sk", "fake", "company", "rules", "0000"].join("-");
let dir: string;
let env: NodeJS.ProcessEnv;
/** The address of each request that carried the key. */
let sent: string[];

const send = (async (input: string | URL | Request, init?: RequestInit) => {
  const { url, headers } = new Request(input, init);
  let hasKey = false;
  headers.forEach((value) => (hasKey ||= value.includes(KEY)));
  if (hasKey) sent.push(url);
  // The gateway's answer to GET /v1/auth/whoami.
  const account = {
    user: { id: "u", email: "a@x.test", name: "A" },
    org: { id: "o", name: "O", plan: "pro" },
  };
  return url.endsWith("/v1/auth/whoami")
    ? Response.json({ authenticated: true, ...account, balanceUsd: 1, monthlySpendUsd: 0 })
    : url.includes("gateway")
      ? new Response(null, { status: 404 })
      : Response.json({ data: [] });
}) as typeof fetch;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "omega-company-keys-"));
  mkdirSync(path.join(dir, "home"));
  env = { HOME: path.join(dir, "home"), OMEGA_HOME: path.join(dir, "home", ".omega"), PATH: "" };
  sent = [];
  vi.stubGlobal("fetch", send);
});
afterEach(() => {
  setManagedSettingsSystemPathForTests(undefined);
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

function company(rules: object | string): void {
  const file = path.join(dir, "company.json");
  writeFileSync(file, typeof rules === "string" ? rules : JSON.stringify(rules));
  setManagedSettingsSystemPathForTests(file);
}

interface Ran {
  readonly code: number;
  readonly text: string;
}

/** What a command prints and its exit code. A refusal that the bin prints itself counts as exit code 2, as there. */
async function ran(
  run: (io: { stdout: Sink; stderr: Sink; env: NodeJS.ProcessEnv }) => Promise<number>,
): Promise<Ran> {
  let text = "";
  const sink: Sink = { write: (chunk) => ((text += chunk), true) };
  try {
    return { code: await run({ stdout: sink, stderr: sink, env }), text };
  } catch (error) {
    if (!(error instanceof ModelPolicyRefusedError)) throw error;
    return { code: 2, text: error.message };
  }
}
interface Sink {
  write(chunk: string): boolean;
}

/** Adds a provider of the person's own, with the key in a variable. */
function ownProvider(): void {
  env.LAB_KEY = KEY;
  const lab = { baseUrl: "https://lab.test/v1", auth: { env: "LAB_KEY" }, defaultModel: "m1" };
  const models = [{ provider: "lab", id: "m1", contextWindow: 200_000 }];
  mkdirSync(env.OMEGA_HOME!, { recursive: true });
  writeFileSync(
    path.join(env.OMEGA_HOME!, "models.json"),
    JSON.stringify({ version: 1, providers: { lab }, models }),
  );
}
const doctorOnline = async (): Promise<Ran> =>
  await ran((io) => runDoctorCommand(["--online"], { ...io, workspace: dir, fetch: send }));

const refresh = (trigger: "manual" | "startup") => async (): Promise<Ran> => {
  env.ANTHROPIC_API_KEY = KEY;
  rmSync(path.join(env.OMEGA_HOME!, "model-list.json"), { force: true }); // else it was asked a moment ago
  return {
    code: 0,
    text: formatModelListRefresh(await refreshModelList({ env, trigger, fetch: send })),
  };
};

interface Command {
  readonly run: () => Promise<Ran>;
  /** The exit code when the rules forbid the key. */
  readonly refused: number | undefined;
  /** The file of the Omega home that the key is stored in. */
  readonly stores?: string;
}
const consoleKey = ["sk", "ant", "api03", KEY].join("-");
const gatewayLogin = async (...args: string[]): Promise<Ran> =>
  await ran((io) => gatewayLoginCommand(args, { ...io, fetchImpl: send }));
function saveLogin(): void {
  const user = { id: "u", email: "a@x.test", name: "A" };
  const org = { id: "o", name: "O", plan: "pro" };
  const gatewayUrl = "https://gateway.futureagi.com";
  saveGatewayAuth({ gatewayUrl, authMode: "device", accessToken: KEY, user, org }, env);
}
/** Runs `command` with a login of the gateway that was saved before. */
const signedIn =
  (command: typeof gatewayWhoamiCommand, ...args: string[]) =>
  async (): Promise<Ran> => {
    saveLogin();
    return await ran((io) => command(args, { ...io, fetchImpl: send }));
  };
const login = async (...args: string[]): Promise<Ran> =>
  await ran((io) => loginCommand(args, { ...io, fetch: send }));
const COMMANDS: Readonly<Record<string, Command>> = {
  "omega provider check --live": {
    run: async () => {
      env.OPENAI_API_KEY = KEY;
      const store = new OmegaProviderStore({ dir, env: {} });
      return await ran((io) =>
        providersCommand(["check", "openai/gpt-4o-mini", "--live"], {
          ...io,
          store,
          cacheDir: dir,
        }),
      );
    },
    refused: 2,
  },
  "omega provider discover": {
    run: async () => {
      ownProvider();
      return await ran((io) => providersCommand(["discover", "lab"], { ...io, fetch: send }));
    },
    refused: 1,
  },
  "omega doctor --online": {
    run: async () => {
      env.ANTHROPIC_API_KEY = KEY;
      return await doctorOnline();
    },
    refused: undefined, // the settings file has a row of its own
  },
  "omega provider rotate": {
    run: async () => {
      const store = new OmegaProviderStore({ dir, env: {} });
      const readStdin = async (): Promise<string> => KEY;
      const run = async (...args: string[]): Promise<Ran> =>
        await ran((io) => providersCommand(args, { ...io, store, fetch: send, readStdin }));
      await run("add", "openai", "--key-stdin");
      const [account] = await store.accountsFor("openai");
      return await run("rotate", account!.id, "--key-stdin");
    },
    refused: 0,
  },
  "omega login anthropic --key": {
    run: async () => await login("anthropic", "--key", consoleKey),
    refused: 2,
    stores: "connect.json",
  },
  "omega login anthropic --api-key --key": {
    run: async () => await login("anthropic", "--api-key", "--key", consoleKey),
    refused: 2,
    stores: "connect.json",
  },
  "omega login --api-key": {
    run: async () => await gatewayLogin("--api-key", KEY, "--json"),
    refused: 2,
    stores: "auth.json",
  },
  "the key form of the full screen": {
    run: async () => {
      const controller = createLiveTuiController({
        args: [],
        workspaceRoot: dir,
        io: { env, fetch: send },
      });
      const { ok, notice } = await controller.loginApiKey!("anthropic", consoleKey);
      await controller.stop?.();
      return { code: ok ? 0 : 2, text: notice ?? "" };
    },
    refused: 2,
    stores: "connect.json",
  },
  "omega whoami": { run: signedIn(gatewayWhoamiCommand), refused: 2 },
  "omega whoami --json": { run: signedIn(gatewayWhoamiCommand, "--json"), refused: 2 },
  "omega credits": { run: signedIn(gatewayCreditsCommand), refused: 2 },
  "omega credits --json": { run: signedIn(gatewayCreditsCommand, "--json"), refused: 2 },
  "omega subscribe": { run: signedIn(subscribeCliCommand), refused: 0 },
  "omega models refresh": { run: refresh("manual"), refused: 0 },
  "the refresh at the start of the full screen": { run: refresh("startup"), refused: 0 },
};

const RULES: readonly (readonly [string, object | string, RegExp])[] = [
  ["another organization", { auth: { forceOrgId: "org_a" } }, /requires organization "org_a"/u],
  [
    "an organization it cannot read",
    { auth: { forceOrgId: { id: "a" } } },
    /company\.json: auth\.forceOrgId is an object/u,
  ],
  [
    "another login method",
    { auth: { forceLoginMethod: "oauth-device" } },
    /requires login method "oauth-device"/u,
  ],
  ["a file it cannot read", "{ not json", /managed settings failed closed.*company\.json/su],
];

it("omega doctor --online checks the permitted keys, and says of the others that they were not sent", async () => {
  company({ auth: { allowedProviders: ["openai"] } });
  Object.assign(env, { OPENAI_API_KEY: KEY, ANTHROPIC_API_KEY: KEY });
  const { text } = await doctorOnline();
  expect(sent).toEqual(["https://api.openai.com/v1/models"]);
  expect(text).toContain(
    'verified: openai; the anthropic key was not sent: Blocked by managed settings: Provider "anthropic" is not permitted by managed policy (allowed: openai).',
  );
});

describe.each(Object.entries(COMMANDS))("%s", (_name, { run, refused, stores }) => {
  const stored = (): boolean => existsSync(path.join(env.OMEGA_HOME!, stores!));
  it.each(RULES)(
    "sends no key when the company asks for %s, and says so",
    async (_what, rules, words) => {
      company(rules);
      const { code, text } = await run();
      expect(sent).toEqual([]);
      expect(text.replaceAll('\\"', '"')).toMatch(words); // --json escapes the quotes
      if (refused !== undefined) expect(code).toBe(refused);
      if (stores !== undefined) expect(stored()).toBe(false);
    },
  );

  it("sends the key when the rules are met, and without rules", async () => {
    company({ auth: { forceOrgId: "org_a" } });
    env.OMEGA_ORG_ID = "org_a";
    await run();
    expect(sent).not.toEqual([]);
    sent = [];
    setManagedSettingsSystemPathForTests(path.join(dir, "none.json"));
    delete env.OMEGA_ORG_ID;
    await run();
    expect(sent).not.toEqual([]);
    if (stores !== undefined) expect(stored()).toBe(true);
  });
});

it("the key form goes by the list of providers, and omega provider add sends no typed key that is forbidden", async () => {
  company({ auth: { allowedProviders: ["openai"] } });
  const form = createLiveTuiController({ args: [], workspaceRoot: dir, io: { env, fetch: send } });
  expect(await form.loginApiKey!("anthropic", consoleKey)).toMatchObject({
    ok: false,
    notice: expect.stringContaining(
      `The rule is auth.allowedProviders in ${path.join(dir, "company.json")}. To permit it, an administrator adds "anthropic" there.`,
    ) as string,
  });
  await form.stop?.();
  const add = async (): Promise<Ran> =>
    await ran((io) =>
      providersCommand(["add", "anthropic"], {
        ...io,
        store: new OmegaProviderStore({ dir, env: {} }),
        isTty: true,
        prompt: async () => consoleKey,
        fetch: send,
      }),
    );
  expect((await add()).code).toBe(0);
  expect(sent).toEqual([]);
  company({ auth: { allowedProviders: ["anthropic"] } });
  await add();
  expect(sent).toEqual(["https://api.anthropic.com/v1/models"]);
});

it("a saved login that is forbidden now is not sent by any view, stays as it is, and can be removed", async () => {
  const auth = path.join(env.OMEGA_HOME!, "auth.json");
  company({ auth: { forceLoginMethod: "api-key" } });
  const { text } = await signedIn(gatewayWhoamiCommand)();
  expect(text).toBe(
    'Login blocked by managed settings: Managed policy requires login method "api-key" (attempted "gateway"). ' +
      `The rule is auth.forceLoginMethod in ${path.join(dir, "company.json")}. Nothing was sent. ` +
      "The saved login of A <a@x.test> is still there; omega logout gateway removes it.\n",
  );
  const options = { gatewayUrl: "https://gateway.futureagi.com", accessToken: KEY, env };
  await expect(fetchGatewayModels({ ...options, fetchImpl: send })).rejects.toThrow(
    "Nothing was sent.",
  );
  await expect(searchGatewayTools({ ...options, fetchImpl: send })).rejects.toThrow(
    "Nothing was sent.",
  );
  expect(sent).toEqual([]);
  expect(existsSync(auth)).toBe(true);
  company({ auth: { allowedProviders: ["openai"] } });
  expect(await signedIn(gatewayWhoamiCommand)()).toMatchObject({
    code: 2,
    text: expect.stringContaining(
      `The rule is auth.allowedProviders in ${path.join(dir, "company.json")}. To permit it, an administrator adds "future-agi" there.`,
    ) as string,
  });
  company({ auth: { allowedProviders: ["openai", "future-agi"] } });
  expect((await signedIn(gatewayWhoamiCommand)()).code).toBe(0);
  company("{ not json");
  expect((await signedIn(runCliLogoutCommand, "gateway")()).code).toBe(0);
  expect(existsSync(auth)).toBe(false);
});

describe("the gateway views of a full-screen chat that was started with --org", () => {
  /** The full screen after `line`; `omega chat --org` hands the organization on in the environment of the chat. */
  const screen = (line: string, org: string): ReturnType<typeof render> => {
    company({ auth: { forceOrgId: "org_a" } });
    saveLogin();
    const cost = { inputTokens: 0, outputTokens: 0, costUsd: 0, costPriced: true };
    const initialStatus = {
      model: "m1",
      sandbox: false,
      turn: 0,
      bgTasks: 0,
      busy: false,
      ...cost,
    };
    return render(
      createElement(ChatApp, {
        controller: {
          start: async (handlers) => handlers.onStatus({ sessionReady: true }),
          submit: () => {},
          interrupt: () => {},
          resolveApproval: () => {},
          stop: () => {},
        },
        initialStatus: { ...initialStatus, statusLabel: "ready" },
        workspaceRoot: dir,
        env: { ...env, OMEGA_ORG_ID: org },
        initialSubmits: [{ text: line }],
      }),
    );
  };

  it.each([
    ["/credits", "/v1/billing/credits"],
    ["/subscribe", "/v1/billing/credits"],
    ["/model gateway", "/v1/models"],
    ["/tools", "/v1/tools?limit=40"],
  ])("%s asks the gateway when the rules permit that organization", async (line, route) => {
    const { unmount } = screen(line, "org_a");
    await vi.waitFor(() => expect(sent).toContain(`https://gateway.futureagi.com${route}`), 15_000);
    unmount();
  });

  it("sends nothing for another organization, whatever the process says", async () => {
    vi.stubEnv("OMEGA_ORG_ID", "org_a");
    const { lastFrame, unmount } = screen("/credits", "org_b");
    await vi.waitFor(() => expect(lastFrame()).toContain("Unable to load Gateway credits"), 15_000);
    unmount();
    vi.unstubAllEnvs();
    expect(sent).toEqual([]);
  });
});

it("a login of the gateway goes by every name a rule may use for it, by --org, and starts no device login that is forbidden", async () => {
  const signsIn = async (auth: object, ...args: string[]): Promise<number> => {
    company({ auth });
    rmSync(path.join(env.OMEGA_HOME!, "auth.json"), { force: true });
    return (await gatewayLogin("--api-key", KEY, ...args)).code;
  };
  for (const name of ["future-agi", "futureagi", "gateway"])
    expect(await signsIn({ allowedProviders: [name], forceLoginMethod: "gateway" }), name).toBe(0);
  expect(await signsIn({ forceOrgId: "org_a" }, "--org", "org_a")).toBe(0);
  expect(await signsIn({ allowedProviders: ["openai"] })).toBe(2);
  const own = ["--gateway-url", "https://gateway.lab.test"]; // the company's own gateway
  for (const name of ["future-agi", "gateway"]) {
    expect(await signsIn({ allowedProviders: [name] }, ...own), name).toBe(0);
    const whoami = await ran((io) => gatewayWhoamiCommand([], { ...io, fetchImpl: send }));
    expect(whoami.code, name).toBe(0);
  }
  expect(await signsIn({ allowedProviders: ["openai"] }, ...own)).toBe(2);

  company({ auth: { forceLoginMethod: "api-key" } });
  const started: string[] = [];
  const device = await ran((io) =>
    gatewayLoginCommand(["--device"], {
      ...io,
      fetchImpl: async (url) => (started.push(String(url)), Response.json({})),
    }),
  );
  expect(device).toEqual({
    code: 2,
    text:
      'Login blocked by managed settings: Managed policy requires login method "api-key" (attempted "gateway"). ' +
      `The rule is auth.forceLoginMethod in ${path.join(dir, "company.json")}.\n`,
  });
  expect(started).toEqual([]);
});

it("omega login claude opens and asks nothing when the rules forbid its key, and --org meets a rule in each form", async () => {
  company({ auth: { forceOrgId: "org_a" } });
  const asked: string[] = [];
  const io = {
    prompt: async (question: string) => (asked.push(question), consoleKey),
    openBrowser: (url: string) => void asked.push(url),
  };
  const claude = (...args: string[]): Promise<Ran> =>
    ran((out) => loginCommand(["claude", ...args], { ...out, ...io, fetch: send }));
  expect(await claude()).toEqual({
    code: 2,
    text:
      'Login blocked by managed settings: Managed policy requires organization "org_a" (pass --org org_a or set OMEGA_ORG_ID). ' +
      `The rule is auth.forceOrgId in ${path.join(dir, "company.json")}.\n`,
  });
  expect(asked).toEqual([]);
  for (const args of [["--key", consoleKey], ["--api-key", "--key", consoleKey], []])
    expect((await claude("--org", "org_a", ...args)).code, args.join(" ")).toBe(0);
  expect((await claude("--org", "org_b", "--key", consoleKey)).code).toBe(2);
});
