import http from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loginCommand } from "./auth-command.js";
import { isKeylessServer, removeKeyless, testAdded } from "./chat/tui/added-servers.js";
import { giveKey, saveService } from "./chat/tui/own-service.js";
import { askAddress, findServer } from "./connect/ask-address.js";
import { readImportSource } from "./connect/model-registry-import.js";
import { loadModelRegistry } from "./connect/model-registry-overlay.js";
import { RedactedSecret } from "./connect/redacted-secret.js";
import { maskedAddress, shownAddress, shownCommand } from "./connect/service-address.js";
import { OmegaConnectStore } from "./connect/store.js";
import { runDoctorCommand } from "./doctor/doctor-command.js";
import { OmegaProviderStore } from "./providers/provider-store.js";
import { askAddedProvider } from "./models-registry-command.js";
import { providersCommand } from "./providers/providers-command.js";

/** What a server of the person's own answers, path by path, and what Omega saves, sends and says then. */

const SAVED = ["made", "up", "saved", "key", "0001"].join("-");
const OWN = ["made", "up", "own", "key", "0002"].join("-");
const IN_ADDRESS = ["made", "up", "word", "0003"].join("-");
const LIST = { data: [{ id: "claude-opus-5-6" }, { id: "team-model" }] };

type Answer = number | "stalls";
let home = "";
let server: http.Server;
let url = "";
/** By `GET /v1/models`; 404 for every other path. */
let answers: (at: string, key: string) => Answer;
let asked: { readonly at: string; readonly key: string }[] = [];

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "omega-own-server-"));
  asked = [];
  answers = () => 404;
  server = http.createServer((request, response) => {
    request.resume();
    const key =
      request.headers.authorization?.replace(/^Bearer /u, "") ??
      String(request.headers["x-api-key"] ?? "");
    const at = `${request.method} ${request.url}`;
    asked.push({ at, key });
    const answer = answers(at.split("?")[0]!, key);
    response.writeHead(answer === "stalls" ? 200 : answer, { "content-type": "application/json" });
    if (answer === "stalls") response.write('{"data":[');
    else response.end(JSON.stringify(answer === 200 ? LIST : {}));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(home, { recursive: true, force: true });
});

const env = (more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  HOME: home,
  OMEGA_HOME: path.join(home, ".omega"),
  PATH: process.env.PATH,
  OMEGA_NO_UPDATE_CHECK: "1",
  OMEGA_DOCTOR_BROWSER_PROBE: "off",
  ...more,
});
const host = () => ({ env: env(), cwd: home });
const at = (baseUrl: string, key = OWN) => ({ id: "mine", baseUrl, key });
const table =
  (rows: Readonly<Record<string, Answer>>) =>
  (where: string): Answer =>
    rows[where] ?? 404;
const providers = () => loadModelRegistry({ env: env(), projectRoot: home }).providers;
const inHome = (name: string): string => path.join(home, ".omega", name);

async function printed<T>(
  run: (sink: { write: (text: string) => boolean }) => Promise<T>,
): Promise<{ code: T; text: string }> {
  let text = "";
  const code = await run({
    write: (part) => {
      text += part;
      return true;
    },
  });
  return { code, text };
}
const provider = (args: readonly string[], key?: string) =>
  printed((sink) =>
    providersCommand(args, {
      stdout: sink,
      stderr: sink,
      env: env(),
      ancestry: () => [],
      ...(key !== undefined ? { readStdin: async () => key } : {}),
    }),
  );
const doctor = (args: readonly string[], more: NodeJS.ProcessEnv = {}) =>
  printed((sink) =>
    runDoctorCommand(args, {
      stdout: sink,
      stderr: sink,
      env: env(more),
      workspace: home,
    } as never),
  );
const rowsOf = (text: string): { id: string; status: string; measured: string }[] =>
  JSON.parse(text).checks;
const login = (args: readonly string[], key: string) =>
  printed((sink) =>
    loginCommand(args, {
      stdout: sink,
      stderr: sink,
      env: env(),
      isTty: true,
      prompt: async () => key,
    }),
  );
/** The key that is saved for the added server `id`. */
async function keyOf(id: string): Promise<string | undefined> {
  const store = new OmegaProviderStore({ env: env() });
  const [account] = await store.accountsFor(id);
  const material = account === undefined ? undefined : await store.resolveSecret(account.id);
  return material?.kind === "api-key" ? material.secret.reveal() : undefined;
}

describe("omega doctor --online with an address of one's own for a company", () => {
  const ways = [
    ["openai", "OPENAI_BASE_URL", "OPENAI_API_KEY", "/v1"],
    ["anthropic", "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", ""],
  ] as const;
  const save = async (vendor: "openai" | "anthropic"): Promise<void> => {
    await new OmegaConnectStore({ dir: path.join(home, ".omega") }).setCredential({
      vendor,
      authMode: "apiKey",
      secret: new RedactedSecret(SAVED),
    });
  };

  it.each(ways)(
    "%s: the key beside the address goes there, not the saved one",
    async (vendor, address, variable, end) => {
      await save(vendor);
      const chat = vendor === "anthropic" ? "POST /v1/messages" : "POST /v1/chat/completions";
      answers = (where, key) =>
        where === "GET /v1/models"
          ? key === OWN
            ? 200
            : 401
          : where === chat
            ? key === OWN
              ? 400
              : 401
            : 404;
      const { text } = await doctor(["--json", "--online"], {
        [address]: `${url}${end}`,
        [variable]: OWN,
      });
      expect(new Set(asked.map(({ key }) => key))).toEqual(new Set([OWN]));
      expect(rowsOf(text).find(({ id }) => id === "credentials")?.measured).toContain(
        `verified: ${vendor}`,
      );
    },
  );

  it.each(ways)(
    "%s: with the address alone the saved key stays here, and a line says so",
    async (vendor, address, _variable, end) => {
      await save(vendor);
      answers = () => 200;
      const { text } = await doctor(["--json", "--online"], { [address]: `${url}${end}` });
      expect(asked).toEqual([]);
      expect(rowsOf(text).find(({ id }) => id === "credentials")).toMatchObject({
        status: "warn",
        measured: expect.stringMatching(
          new RegExp(`saved ${vendor} key was not sent.*${address}.*127\\.0\\.0\\.1`, "u"),
        ),
      });
    },
  );

  it("a server that knows no such path is not verified", async () => {
    const { text } = await doctor(["--json", "--online"], {
      OPENAI_BASE_URL: `${url}/v1`,
      OPENAI_API_KEY: OWN,
    });
    expect(asked.length).toBeGreaterThan(0);
    expect(text).not.toContain("verified: openai");
  });
});

describe("only the address of a server is shown", () => {
  it.each([
    ["http://127.0.0.1:8317/v1", "http://127.0.0.1:8317/v1"],
    [`https://me:${IN_ADDRESS}@llm.example.com/v1`, "https://llm.example.com/v1"],
    [`https://llm.example.com/v1?api_key=${IN_ADDRESS}#part`, "https://llm.example.com/v1"],
    [`https://llm.example.com?api_key=${IN_ADDRESS}`, "https://llm.example.com"],
    [`127.0.0.1:8317/v1?key=${IN_ADDRESS}`, "127.0.0.1:8317/v1"],
    [`https://me:${IN_ADDRESS}/x@llm.example.com/v1`, ""],
  ])("%s", (typed, shown) => {
    expect(shownAddress(typed)).toBe(shown);
    expect(maskedAddress(typed)).not.toContain(IN_ADDRESS);
  });

  it.each([
    ["/login http://127.0.0.1:8317", "/login http://127.0.0.1:8317"],
    [
      `/login https://me:${IN_ADDRESS}@llm.example.com/v1?key=${IN_ADDRESS}`,
      "/login https://llm.example.com/v1",
    ],
    [`/login me:${IN_ADDRESS}@127.0.0.1:8317/v1`, "/login 127.0.0.1:8317/v1"],
    [
      `/provider add --openai-compatible=https://llm.example.com/v1?key=${IN_ADDRESS} --id mine`,
      "/provider add --openai-compatible=https://llm.example.com/v1 --id mine",
    ],
    [`/login llm.example.com/v1?api_key=${IN_ADDRESS}`, "/login llm.example.com/v1"],
    [`/login localhost/v1?key=${IN_ADDRESS}`, "/login localhost/v1"],
    [
      `/provider add me:${IN_ADDRESS}@llm.example.com --id mine`,
      "/provider add llm.example.com --id mine",
    ],
    ["/login openai", "/login openai"],
    ["why does https://example.com/a?b=c fail", "why does https://example.com/a?b=c fail"],
    [
      "/models import https://example.com/list.json?part=1",
      "/models import https://example.com/list.json?part=1",
    ],
  ])("%s as a command", (typed, shown) => expect(shownCommand(typed)).toBe(shown));

  it("omega doctor names the missing /v1 without what follows the address, as text and as JSON", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
    const more = { OPENAI_BASE_URL: `${url}?api_key=${IN_ADDRESS}`, OPENAI_API_KEY: OWN };
    for (const args of [["--online"], ["--json", "--online"]]) {
      const { text } = await doctor(args, more);
      expect(text).toContain(`set it to ${url}/v1`);
      expect(text).not.toContain(IN_ADDRESS);
    }
    for (const args of [[], ["--json"]])
      expect((await doctor(args, more)).text).not.toContain(IN_ADDRESS);
  });

  it("omega doctor shows a server from a file written by hand without them", async () => {
    await login([url, "--id", "mine", "--keyless", "--model", "team-model"], "");
    const file = JSON.parse(readFileSync(inHome("models.json"), "utf8"));
    file.providers.mine.baseUrl = `${url}/v1?team=${IN_ADDRESS}`;
    writeFileSync(inHome("models.json"), JSON.stringify(file), { mode: 0o600 });
    for (const args of [[], ["--json"], ["--online"], ["--json", "--online"]]) {
      const { text } = await doctor(args);
      expect(text).toContain("mine");
      expect(text).not.toContain(IN_ADDRESS);
    }
  });
});

describe("a refused key stays a refusal, whichever path said it", () => {
  const PUBLIC_LIST = { "GET /v1/models": 200, "POST /v1/chat/completions": 401 } as const;

  it("a list that everybody may read, and a chat that refuses the key", async () => {
    answers = table(PUBLIC_LIST);
    expect(await askAddress(at(`${url}/v1`), { env: env() })).toMatchObject({
      ok: false,
      status: 401,
    });
    const found = await findServer(at(url), { env: env() });
    expect(found).toMatchObject({ answer: { ok: false, status: 401 } });
    expect(found.hasNoList).toBeUndefined();
  });

  it("the same where the other way takes the key: that one is used", async () => {
    answers = table({ ...PUBLIC_LIST, "POST /v1/messages": 400 });
    expect(await askAddress(at(`${url}/v1`), { env: env() })).toMatchObject({
      ok: true,
      kind: "anthropic",
    });
  });

  it.each([401, 403])("no list, and %i from the messages path", async (status) => {
    answers = table({ "POST /v1/messages": status });
    expect(await askAddress(at(`${url}/v1`), { env: env() })).toMatchObject({ ok: false, status });
    const found = await findServer(at(url), { env: env() });
    expect(found).toMatchObject({ answer: { ok: false, status } });
    expect(found.hasNoList).toBeUndefined();
  });

  it("a server without a list that takes the key is no refusal, though its list path wants a bearer token", async () => {
    server.removeAllListeners("request");
    server.on("request", (request: http.IncomingMessage, response: http.ServerResponse) => {
      request.resume();
      const isBearer = request.headers.authorization === `Bearer ${OWN}`;
      response.writeHead(!isBearer ? 401 : request.url === "/v1/chat/completions" ? 400 : 404);
      response.end("{}");
    });
    expect(await findServer(at(url), { env: env() })).toMatchObject({
      baseUrl: `${url}/v1`,
      hasNoList: { kind: "openai-compatible" },
    });
    expect(await findServer(at(`${url}/v1`), { env: env() })).toMatchObject({
      hasNoList: { kind: "openai-compatible" },
    });
  });

  it.each([
    ["a refused chat behind a public list", { ...PUBLIC_LIST }],
    ["no list and a refused messages path", { "POST /v1/messages": 401 }],
    ["no list at all", {}],
    ["a server in trouble", { "GET /v1/models": 500 }],
    ["a list that is refused with 403", { "GET /v1/models": 403 }],
  ] as const)("provider add --discover saves neither key nor server: %s", async (_name, rows) => {
    answers = table(rows);
    const { code, text } = await provider(
      [
        "add",
        "--openai-compatible",
        `${url}/v1`,
        "--id",
        "mine",
        "--key-stdin",
        "--discover",
        "--json",
      ],
      OWN,
    );
    expect(code).toBe(1);
    expect(text).toContain("Nothing was saved.");
    expect(JSON.parse(text.split("\n")[0]!)).toMatchObject({
      modelRegistry: { action: "provider-add", ok: false },
    });
    expect(text).not.toContain(OWN);
    expect(providers()).toEqual([]);
    expect(existsSync(inHome("providers.json"))).toBe(false);
  });

  it("omega login <address> says that the key was not accepted, and saves nothing", async () => {
    answers = table(PUBLIC_LIST);
    const { code, text } = await login([url], OWN);
    expect(code).toBe(1);
    expect(text).toContain("did not accept this key. Nothing was saved.");
    expect(providers()).toEqual([]);
  });
});

describe("a service is saved only when the command says so", () => {
  it("one that refuses the key between the question and the saving", async () => {
    answers = () => 401;
    const saved = await saveService({ url: `${url}/v1`, key: OWN, ids: ["team-model"] }, host());
    expect(saved).toMatchObject({
      ok: false,
      why: expect.stringContaining("did not accept this key"),
    });
    expect(providers()).toEqual([]);
  });

  it("the receipt of a saved one says ok", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
    const { code, text } = await provider(
      [
        "add",
        "--openai-compatible",
        `${url}/v1`,
        "--id",
        "mine",
        "--key-stdin",
        "--discover",
        "--json",
      ],
      OWN,
    );
    expect(code).toBe(0);
    expect(JSON.parse(text)).toMatchObject({
      modelRegistry: { action: "provider-add", ok: true, discover: { ok: true } },
    });
  });
});

describe("a server that does not say which models it has has tested no key", () => {
  beforeEach(async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
    expect((await login([url, "--id", "mine"], SAVED)).code).toBe(0);
    answers = () => 404;
  });

  it("omega doctor --online does not call it verified", async () => {
    const { text } = await doctor(["--json", "--online"]);
    expect(rowsOf(text).find(({ id }) => id === "credentials")?.measured).not.toContain("verified");
    expect(rowsOf(text).find(({ id }) => id === "model-server")).toMatchObject({
      status: "warn",
      measured: expect.stringContaining("not tested"),
    });
  });

  it("another key does not take the place of the saved one, in the chat or in a shell", async () => {
    expect(await giveKey("mine", OWN, host())).toMatchObject({
      ok: false,
      why: expect.stringContaining("cannot be tested"),
    });
    expect(await keyOf("mine")).toBe(SAVED);
    const { code, text } = await provider(["rotate", "mine", "--key-stdin"], OWN);
    expect(code).toBe(1);
    expect(text).toContain("The old key is still active");
    expect(await keyOf("mine")).toBe(SAVED);
    expect((await provider(["test", "mine"])).code).toBe(1);
  });

  it("nor one that the chat path refuses behind a public list", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 401 });
    expect(await giveKey("mine", OWN, host())).toMatchObject({ ok: false });
    expect((await provider(["rotate", "mine", "--key-stdin"], OWN)).code).toBe(1);
    expect(await keyOf("mine")).toBe(SAVED);
  });
});

describe("a list that everybody may read does not test the key", () => {
  it("of a saved server: doctor, check --live and the list of accounts say that it is refused", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
    await login([url, "--id", "mine"], SAVED);
    expect((await provider(["check", "mine", "--live"])).code).toBe(0);
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 401 });
    const { text } = await doctor(["--json", "--online"]);
    expect(rowsOf(text).find(({ id }) => id === "model-server")).toMatchObject({
      status: "fail",
      measured: expect.stringContaining("does not accept the key"),
    });
    expect(rowsOf(text).find(({ id }) => id === "credentials")?.measured).not.toContain("verified");
    expect((await provider(["check", "mine", "--live"])).code).toBe(1);
    expect(await testAdded("mine", env(), home)).toContain("does not accept the key");
  });

  it("of the server in OPENAI_BASE_URL", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 401 });
    const { text } = await doctor(["--json", "--online"], {
      OPENAI_BASE_URL: `${url}/v1`,
      OPENAI_API_KEY: OWN,
    });
    expect(rowsOf(text).find(({ id }) => id === "credentials")).toMatchObject({
      status: "fail",
      measured: expect.stringContaining("key rejected: openai (HTTP 401"),
    });
  });

  it("a server without a list gets another key where it is connected again", async () => {
    answers = table({ "POST /v1/chat/completions": 400 });
    expect((await login([url, "--model", "team-model"], SAVED)).code).toBe(0);
    const [before] = providers();
    expect(await login([url, "--model", "team-model"], OWN)).toMatchObject({ code: 0 });
    expect(providers()).toMatchObject([{ id: before!.id }]);
    expect(await keyOf(before!.id)).toBe(OWN);
  });
});

describe("a server without a key that is removed", () => {
  it("is no longer what new chats and this project use", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
    expect((await login([url, "--id", "mine", "--keyless"], "")).code).toBe(0);
    const settings = (): { backend?: string; model?: string } =>
      JSON.parse(readFileSync(inHome("config.json"), "utf8"));
    expect(settings().backend).toBe("mine");
    const project = path.join(home, ".omega", "chat.config.json");
    writeFileSync(project, JSON.stringify({ backend: "mine", model: "team-model", theme: "dark" }));
    expect(isKeylessServer("mine", env(), home)).toBe(true);
    expect(await removeKeyless("mine", env(), home)).toBe(true);
    expect(providers()).toEqual([]);
    expect(settings()).not.toHaveProperty("backend");
    expect(settings()).not.toHaveProperty("model");
    expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({ theme: "dark" });
  });

  it("leaves another default alone", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
    await login([url, "--id", "first", "--keyless"], "");
    await login([url, "--id", "second", "--keyless"], "");
    expect(await removeKeyless("second", env(), home)).toBe(true);
    expect(JSON.parse(readFileSync(inHome("config.json"), "utf8")).backend).toBe("first");
  });
});

describe("an answer that begins and does not end", () => {
  it("is a result with words, not an error that is thrown", async () => {
    answers = () => "stalls";
    expect(
      await readImportSource(`${url}/v1/models`, { allowLoopbackHttp: true, timeoutMs: 200 }),
    ).toEqual({ ok: false, error: "could not fetch it (timed out)" });
    const noReader = (async (_: string, init: RequestInit) => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: null,
      text: () =>
        new Promise((_done, fail) =>
          init.signal!.addEventListener("abort", () => fail(init.signal!.reason)),
        ),
    })) as unknown as typeof fetch;
    // The timer of a signal keeps no process running, so something else has to.
    const awake = setInterval(() => undefined, 50);
    expect(
      await readImportSource("https://llm.example.com/v1/models", {
        fetch: noReader,
        timeoutMs: 100,
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("timed out") });
    clearInterval(awake);
  });

  it("the test in the list of accounts says it in one line", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
    await login([url, "--id", "mine"], SAVED);
    answers = () => "stalls";
    expect(await testAdded("mine", env(), home, 200)).toMatch(
      /^127\.0\.0\.1:\d+ did not answer in time\. Start it, then try again\./u,
    );
  });
});

describe("explicit Anthropic discovery and non-auth chat failures never verify or persist a key", () => {
  it.each([
    [
      "rejected chat (401) behind public /v1/models",
      { "GET /v1/models": 200, "POST /v1/messages": 401 },
      401,
    ],
    [
      "missing chat path (404) behind public /v1/models",
      { "GET /v1/models": 200, "POST /v1/messages": 404 },
      404,
    ],
    [
      "unavailable chat path (503) behind public /v1/models",
      { "GET /v1/models": 200, "POST /v1/messages": 503 },
      503,
    ],
    ["rejected /v1/models (401)", { "GET /v1/models": 401 }, 401],
  ] as const)(
    "provider add --anthropic-compatible --discover saves neither key nor server: %s",
    async (_name, rows, expectedStatus) => {
      answers = table(rows);
      const { code, text } = await provider(
        [
          "add",
          "--anthropic-compatible",
          url,
          "--id",
          "ant-mine",
          "--key-stdin",
          "--discover",
          "--json",
        ],
        OWN,
      );
      expect(code).toBe(1);
      expect(text).toContain("Nothing was saved.");
      expect(JSON.parse(text.split("\n")[0]!)).toMatchObject({
        modelRegistry: { action: "provider-add", ok: false, status: expectedStatus },
      });
      expect(text).not.toContain(OWN);
      expect(providers()).toEqual([]);
      expect(existsSync(inHome("providers.json"))).toBe(false);
    },
  );

  it("provider add --anthropic-compatible --discover succeeds when chat accepts the key (400)", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/messages": 400 });
    const { code, text } = await provider(
      [
        "add",
        "--anthropic-compatible",
        url,
        "--id",
        "ant-mine",
        "--key-stdin",
        "--discover",
        "--json",
      ],
      OWN,
    );
    expect(code).toBe(0);
    expect(JSON.parse(text)).toMatchObject({
      modelRegistry: { action: "provider-add", ok: true, discover: { ok: true } },
    });
    expect(await keyOf("ant-mine")).toBe(OWN);
  });

  it.each([401, 404, 503] as const)(
    "public /v1/models=200 + chat HTTP %i never verifies, never persists on --discover, and never rotates stored key",
    async (chatCode) => {
      // 1. Direct askAddress with testsKey: true rejects it for both kinds and auto-detected kind.
      answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": chatCode });
      expect(
        await askAddress({ ...at(`${url}/v1`), testsKey: true }, { env: env() }),
      ).toMatchObject({
        ok: false,
        status: chatCode,
      });
      expect(
        await askAddress(
          { ...at(`${url}/v1`), kind: "openai-compatible", testsKey: true },
          { env: env() },
        ),
      ).toMatchObject({ ok: false, status: chatCode });

      // 2. provider add --openai-compatible --discover persists nothing.
      const added = await provider(
        [
          "add",
          "--openai-compatible",
          `${url}/v1`,
          "--id",
          "fail-add",
          "--key-stdin",
          "--discover",
          "--json",
        ],
        OWN,
      );
      expect(added.code).toBe(1);
      expect(added.text).toContain("Nothing was saved.");
      expect(providers()).toEqual([]);

      // 3. doctor --online on OPENAI_BASE_URL never marks credentials verified.
      const envDoc = await doctor(["--json", "--online"], {
        OPENAI_BASE_URL: `${url}/v1`,
        OPENAI_API_KEY: OWN,
      });
      expect(rowsOf(envDoc.text).find(({ id }) => id === "credentials")?.measured).not.toContain(
        "verified: openai",
      );

      // 4. For an already-saved server, doctor, check --live, testAdded, giveKey, and rotate all refuse to verify or replace the stored key.
      answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
      expect((await login([url, "--id", "saved-srv"], SAVED)).code).toBe(0);

      answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": chatCode });
      const srvDoc = await doctor(["--json", "--online"]);
      expect(rowsOf(srvDoc.text).find(({ id }) => id === "credentials")?.measured).not.toContain(
        "verified",
      );
      expect(rowsOf(srvDoc.text).find(({ id }) => id === "model-server")?.status).not.toBe("ok");
      expect((await provider(["check", "saved-srv", "--live"])).code).toBe(1);
      expect(await testAdded("saved-srv", env(), home)).not.toContain("✓");
      expect(await giveKey("saved-srv", OWN, host())).toMatchObject({ ok: false });
      expect(await keyOf("saved-srv")).toBe(SAVED);
      const rotated = await provider(["rotate", "saved-srv", "--key-stdin"], OWN);
      expect(rotated.code).toBe(1);
      expect(rotated.text).toContain("The old key is still active");
      expect(await keyOf("saved-srv")).toBe(SAVED);
    },
  );
});

describe("authoritative providers.json shadowing and authenticated chat verification", () => {
  it("refuses overwriting a shadowed models.json credential when providers.json owns the ID, and requires chat verification for key tests", async () => {
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
    expect((await login([url, "--id", "corp"], SAVED)).code).toBe(0);
    expect(await keyOf("corp")).toBe(SAVED);

    // Add an authoritative providers.json entry with the same ID ("corp"), preserving existing stored accounts.
    const existingProvidersFile = existsSync(inHome("providers.json"))
      ? JSON.parse(readFileSync(inHome("providers.json"), "utf8"))
      : {};
    writeFileSync(
      inHome("providers.json"),
      JSON.stringify({
        ...existingProvidersFile,
        providers: [
          {
            id: "corp",
            label: "Corp Authoritative",
            kind: "openai-compatible",
            baseUrl: `${url}/v1`,
            apiKeyEnv: "CORP_KEY",
            defaultModel: "team-model",
          },
        ],
      }),
      { mode: 0o600 },
    );

    // Public /models=200 + chat 404/503/401 must fail key testing on the authoritative providers.json entry too.
    for (const chatCode of [401, 404, 503] as const) {
      answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": chatCode });
      expect(
        await askAddedProvider("corp", { env: env({ CORP_KEY: OWN }), testsKey: true }),
      ).toMatchObject({ ok: false, status: chatCode });
    }
    answers = table({ "GET /v1/models": 200, "POST /v1/chat/completions": 400 });
    expect(
      await askAddedProvider("corp", { env: env({ CORP_KEY: OWN }), testsKey: true }),
    ).toMatchObject({ ok: true });

    // Neither TUI giveKey nor CLI provider rotate may overwrite the shadowed models.json stored credential.
    expect(await giveKey("corp", OWN, host())).toMatchObject({
      ok: false,
      why: expect.stringContaining("providers.json"),
    });
    expect(await keyOf("corp")).toBe(SAVED);
    const rot = await provider(["rotate", "corp", "--key-stdin"], OWN);
    expect(rot.code).toBe(1);
    expect(await keyOf("corp")).toBe(SAVED);
  });
});
