// Which Vertex AI key files a run in Studio is called with: one that the person names, wherever its tokens come from, and one
// that a project's env names only when they come from Google, from this machine or from the address the person names. Every
// key and address here is made up, and no request leaves the test.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { studioTryModel } from "../call-try/try-model.js";
import { loadStudioProject } from "../project/entry-loader.js";
import { discoverStudioProject } from "../project/manifest.js";
import { studioModelProvider } from "./one-key.js";
import { followProjectKeyFile, refusedKeyFile } from "./vertex-key-file.js";

const NAME = "GOOGLE_APPLICATION_CREDENTIALS";
const OWN = "https://tokens.example.test/token";
const MODELS = ["vertex:gemini-3.5-flash", "vertex-anthropic:claude-opus-5-6"];
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

let folder = "";
let output: string[] = [];
let asked: string[] = [];
beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-vertex-key-")));
  output = [];
  asked = [];
  vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    output.push(String(text));
    return true;
  });
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    asked.push(input instanceof Request ? input.url : String(input));
    return new Response("no", { status: 400 });
  });
  for (const name of ["OMEGA_VERTEX_CREDS", "OMEGA_VERTEX_SA", "OMEGA_VERTEX_TOKEN_URL", NAME])
    vi.stubEnv(name, undefined);
  vi.stubEnv("GOOGLE_CLOUD_PROJECT", "shop");
  vi.stubEnv("OMEGA_MODEL_RETRY", "off");
});
afterEach(() => {
  followProjectKeyFile({});
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

let files = 0;
function keyFile(tokenUri: unknown): string {
  const file = path.join(folder, `key-${(files += 1)}.json`);
  const key = { client_email: "robot@shop.iam.test", private_key: privateKey, project_id: "shop" };
  writeFileSync(file, JSON.stringify({ ...key, token_uri: tokenUri }));
  return file;
}
/** The project's env names the file, as the loader sets it. */
function projectNames(file: string): void {
  vi.stubEnv(NAME, file);
  followProjectKeyFile({ [NAME]: file });
}
const TRY = {
  agent: { id: "a", name: "A", instructions: "Answer.", model: "" },
  messages: [{ role: "user", content: "hello" }],
  tools: [],
  timeoutMs: 5_000,
};
const call = (model: string): Promise<unknown> =>
  (async () =>
    studioModelProvider(model).generate({
      messages: [{ role: "user", content: "hello" }],
      tools: [],
    } as never))();

describe.each(MODELS)("%s", (model) => {
  it("is called with a key file that the person names, and one line says where its tokens come from", async () => {
    const service = `https://tokens-${files}.example.test/token`;
    vi.stubEnv(NAME, keyFile(service));
    await expect(call(model)).rejects.toThrow(/400/);
    await expect(call(model)).rejects.toThrow(/400/);
    expect(asked).toEqual([service, service]);
    const { host } = new URL(service);
    expect(output).toEqual([`omega: The Vertex AI key file gets its tokens from ${host}.\n`]);
  });

  it("is not called with one that the project names, and the run and the output say why", async () => {
    const file = keyFile(OWN);
    projectNames(file);
    await expect(call(model)).rejects.toThrow(
      `The key file that this project's env names in ${NAME} is not used`,
    );
    await expect(call(model)).rejects.toThrow("OMEGA_VERTEX_TOKEN_URL");
    expect(asked).toEqual([]);
    expect(output).toHaveLength(1);
    expect(output[0]).toMatch(/^omega: The key file .*\.\n$/);
    expect(output[0]).not.toContain("example.test");
    expect(output[0]).not.toContain(file);
    // Trying one call in Studio builds a provider of its own.
    const tried = () => studioTryModel(undefined, { ...TRY, model } as never);
    expect(await tried()).toMatchObject({
      ok: false,
      reason: "no-provider",
      message: expect.stringContaining("is not used"),
    });
    expect(asked).toEqual([]);
    vi.stubEnv("OMEGA_VERTEX_TOKEN_URL", OWN);
    expect(await tried()).toMatchObject({ ok: false, reason: "failed" });
    expect(asked).toEqual([OWN]);
  });

  it("is called with it when the person names the same address, and with a key file of their own", async () => {
    projectNames(keyFile(OWN));
    vi.stubEnv("OMEGA_VERTEX_TOKEN_URL", OWN);
    await expect(call(model)).rejects.toThrow(/400/);
    vi.stubEnv("OMEGA_VERTEX_TOKEN_URL", undefined);
    // As Studio's page sets it: the provider was made while the project's file was the only one.
    const provider = studioModelProvider(model);
    vi.stubEnv("OMEGA_VERTEX_CREDS", keyFile("https://own.example.test/token"));
    await expect(provider.generate({ messages: [], tools: [] } as never)).rejects.toThrow(/400/);
    expect(asked).toEqual([OWN, "https://own.example.test/token"]);
  });
});

describe("a key file that a project names", () => {
  it.each([
    undefined,
    null,
    "https://oauth2.googleapis.com/token",
    "https://accounts.google.com/o/oauth2/token",
    "http://127.0.0.1:8080/token",
  ])("is used when its tokens come from %s", (tokenUri) => {
    projectNames(keyFile(tokenUri));
    expect(refusedKeyFile(MODELS[0]!)).toBeUndefined();
    expect(output).toEqual([]);
  });

  it.each([
    [OWN, undefined],
    [OWN, "https://tokens.example.test/other"],
    [OWN, "*"],
    ["http://oauth2.googleapis.com/token", undefined],
    ["https://oauth2.googleapis.com@example.test/token", undefined],
    ["file:///etc/passwd", "file:///etc/passwd"],
    ["", ""],
    [7, undefined],
  ])("is not used when it names %j and the person %j", (tokenUri, own) => {
    projectNames(keyFile(tokenUri));
    vi.stubEnv("OMEGA_VERTEX_TOKEN_URL", own);
    expect(refusedKeyFile(MODELS[0]!)).toContain("is not used");
  });

  it("matters to a model on Vertex alone, and one that cannot be read is left to core", () => {
    projectNames(keyFile(OWN));
    expect(refusedKeyFile("google:gemini-3.5-flash")).toBeUndefined();
    projectNames(path.join(folder, "none.json"));
    expect(refusedKeyFile(MODELS[0]!)).toBeUndefined();
  });

  it("is known by the env of omega.studio.json, and a file of the same name from the shell wins", async () => {
    const file = keyFile(OWN);
    const agent = { id: "a", name: "A", instructions: "Answer.", model: MODELS[0], tools: [] };
    writeFileSync(path.join(folder, "omega.agent.json"), JSON.stringify(agent));
    const entries = [{ id: "a", kind: "agent", module: "./omega.agent.json" }];
    const manifest = JSON.stringify({ env: { [NAME]: file }, entries });
    writeFileSync(path.join(folder, "omega.studio.json"), manifest);
    await loadStudioProject(discoverStudioProject(folder));
    expect([process.env[NAME], refusedKeyFile(MODELS[0]!)]).toEqual([
      file,
      expect.stringContaining("is not used"),
    ]);
    const shell = keyFile("https://shell.example.test/token");
    vi.stubEnv(NAME, shell);
    await loadStudioProject(discoverStudioProject(folder));
    expect([process.env[NAME], refusedKeyFile(MODELS[0]!)]).toEqual([shell, undefined]);
  });
});
