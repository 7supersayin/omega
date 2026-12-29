import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { type DeploymentCreateRequest, deploymentIdempotencyKey } from "@omega/agent-server";
import { afterEach, describe, expect, it } from "vitest";
import { deployCommand } from "./deploy-command.js";
import { capture, type Fake, fakePlatform, ID, workdir } from "./deploy-platform-fixture.js";

// The real command against a control plane on 127.0.0.1 that treats settings as a real one does: an empty `env` or `secretRefs` clears; what is
// left out stays as the version has it that this one follows, and its answers say so. An older one clears then too, and says nothing.
const NAME = "sample";
const ROUTE = "/workspace/deployments";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

interface Revision {
  readonly env: Readonly<Record<string, string>>;
  readonly secretRefs: readonly string[];
}
type Create = Partial<DeploymentCreateRequest>;

class Plane {
  /** Revision 1 is the first. */
  readonly revisions: Revision[] = [];
  readonly requests: string[] = [];
  readonly creates: Create[] = [];
  readonly keys: string[] = [];
  live: number | null = null;
  /** false: an older control plane. */
  keeps = true;
  /** Every create is refused with this. */
  refusal: { readonly status: number; readonly error: object } | undefined;
  /** A new version is live with the create's answer, not with the first read after it. */
  atOnce = false;
  /** The status of the create's answer. */
  accepted = 202;
  /** Versions that never ran. */
  readonly failed = new Set<number>();

  get serves(): Revision | undefined {
    return this.revisions[(this.live ?? 0) - 1];
  }

  /** Another person, or the page: a new version with these settings beside those that are live. */
  change(revision: Partial<Revision>): void {
    this.revisions.push({ env: {}, secretRefs: [], ...this.serves, ...revision });
    this.live = this.revisions.length;
  }

  answer(method: string, route: string, key: string, body: string): [number, unknown] {
    this.requests.push(`${method} ${route}`);
    if (method === "GET" && route === "")
      return [200, { deployments: this.revisions.length === 0 ? [] : [this.#view()] }];
    if (method === "GET") {
      this.live = this.revisions.length;
      return [200, this.#view()];
    }
    const create = JSON.parse(body) as Create;
    this.creates.push(create);
    this.keys.push(key);
    if (this.refusal !== undefined) return [this.refusal.status, { error: this.refusal.error }];
    const before = this.keeps ? this.serves : undefined;
    this.revisions.push({
      env: create.env ?? before?.env ?? {},
      secretRefs: [
        ...(create.secretRefs ?? before?.secretRefs ?? []),
        ...Object.keys(create.secrets ?? {}),
      ].sort(),
    });
    if (this.atOnce) this.live = this.revisions.length;
    return [
      this.accepted,
      { ...this.#view(), secretsStored: Object.keys(create.secrets ?? {}).sort() },
    ];
  }

  #view() {
    const newest = this.revisions.length;
    const masked = (env: Revision["env"]) =>
      Object.fromEntries(Object.keys(env).map((name) => [name, "[redacted]"]));
    return {
      id: ID,
      name: NAME,
      revision: newest,
      status: this.live === newest ? "live" : "building",
      url: this.live === null ? null : "https://served.example",
      studioUrl: null,
      message: null,
      liveRevision: this.live,
      revisions: this.revisions.map((one, at) => ({
        env: masked(one.env),
        secretRefs: one.secretRefs,
        revision: at + 1,
        status: this.failed.has(at + 1) ? "failed" : this.live === at + 1 ? "live" : "superseded",
        ...(this.failed.has(at + 1) ? {} : { liveAt: `2026-12-0${at + 1}T10:00:00.000Z` }),
      })),
      ...(this.keeps ? { redeploy: { keepEnv: true, revision: this.live ?? newest } } : {}),
    };
  }
}

type Target = "--control-plane" | "--platform";

async function setup(target: Target = "--control-plane") {
  const plane = new Plane();
  const fake: Fake = await fakePlatform({
    platform: (request: IncomingMessage, response: ServerResponse) => {
      const { method, url, body } = fake.platform.at(-1)!;
      const route = url.split(ROUTE)[1]!;
      const key = String(request.headers["idempotency-key"] ?? "");
      const [status, answer] = plane.answer(method, route, key, body);
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(answer));
      return true;
    },
  });
  const work = await workdir();
  const dir = await mkdtemp(path.join(tmpdir(), "omega-deploy-kept-"));
  cleanups.push(fake.close, work.cleanup, () => rm(dir, { recursive: true, force: true }));
  const project = path.join(dir, "project");
  await mkdir(project);
  const file = (name: string, text: string) => writeFile(path.join(project, name), text);
  await file("package.json", JSON.stringify({ name: NAME, private: true, type: "module" }));
  await file("langgraph.json", JSON.stringify({ graphs: { agent: "./agent.mjs:graph" } }));
  await file("agent.mjs", "export const graph = {};\n");
  const token = path.join(dir, "token");
  await writeFile(token, "synthetic-token\n", { mode: 0o600 });
  const deploy = async (...options: string[]) => {
    const run = capture(
      target === "--platform"
        ? { OMEGA_PLATFORM_URL: fake.origin, OMEGA_PLATFORM_FA_URL: fake.origin }
        : {},
    );
    const connection =
      target === "--platform"
        ? ["--platform", "--token-file", work.keyFile]
        : ["--control-plane", fake.origin, "--token-file", token];
    const code = await deployCommand(
      [...connection, "--project", project, "--name", NAME, ...options],
      run.io,
    );
    return { code, out: run.out.join("\n"), err: run.err.join("\n"), text: run.text() };
  };
  return { plane, deploy, file, url: fake.origin, token };
}

const TONE = { env: { TONE: "plain-value-a" }, secretRefs: ["WORD"] };

describe.each<Target>(["--control-plane", "--platform"])("a plain omega deploy %s", (target) => {
  it("keeps every setting and secret of the live version, and names them", async () => {
    const { plane, deploy } = await setup(target);
    expect(await deploy("--env", "TONE=plain-value-a", "--secret", "WORD")).toMatchObject({
      code: 0,
    });
    plane.change({ env: { ...TONE.env, BYHAND: "plain-value-b" } });
    const { code, out, err, text } = await deploy();
    expect(code).toBe(0);
    expect(plane.serves).toEqual({
      env: { TONE: "plain-value-a", BYHAND: "plain-value-b" },
      secretRefs: ["WORD"],
    });
    expect(plane.creates.at(-1)).not.toHaveProperty("env");
    expect(plane.creates.at(-1)).not.toHaveProperty("secretRefs");
    expect(out).toContain("  Kept from revision 2: BYHAND, TONE, WORD (secret)");
    expect(err).not.toMatch(/kept|setting|secret/iu);
    expect(text).not.toMatch(/plain-value|redacted|removed|Not passed|Gone/u);
  });

  it("calls nothing kept on an older control plane, which clears: it names the loss and the ways back", async () => {
    const { plane, deploy, url, token } = await setup(target);
    plane.keeps = false;
    plane.change(TONE);
    const { code, out } = await deploy();
    expect(code).toBe(0);
    expect(plane.serves).toEqual({ env: {}, secretRefs: [] });
    expect(out).not.toContain("Kept");
    expect(out).toContain(
      "  This server does not keep settings between deploys. Gone now: TONE, WORD (secret).\n",
    );
    const connection =
      target === "--platform"
        ? "--platform --token-file <your key file>"
        : `--control-plane '${url}' --token-file '${token}'`;
    expect(out).toContain(
      `  To get them back, add --env TONE=... --secret WORD to the same deploy, or go back to revision 1: omega deploy rollback 1 ${connection} --name '${NAME}' --yes`,
    );
  });
});

describe("a deploy to a control plane", () => {
  it("says nothing of settings where there are none, and asks for nothing more than before", async () => {
    const { plane, deploy } = await setup();
    for (const _ of ["the first version", "the next one"])
      expect((await deploy()).text).not.toMatch(/kept|passed|stored|gone/iu);
    expect(plane.requests).toEqual(["POST ", `GET /${ID}`, "POST ", `GET /${ID}`]);
  });

  it.each([
    ["that failed", [2]],
    ["that it was rolled back from", []],
  ])("follows the live version, not a later one %s", async (_, failed) => {
    const { plane, deploy } = await setup();
    plane.change(TONE);
    plane.change({ env: { WRONG: "b" }, secretRefs: [] });
    for (const one of failed) plane.failed.add(one);
    plane.live = 1;
    expect((await deploy()).out).toContain("  Kept from revision 1: TONE, WORD (secret)");
    expect(plane.serves).toEqual(TONE);
  });

  it("names what a version had that never ran, for a server takes nothing from it", async () => {
    const { plane, deploy } = await setup();
    plane.change(TONE);
    plane.failed.add(1);
    plane.live = null;
    const { out } = await deploy();
    expect(out).toContain(
      "  Revision 1 never ran, so its settings were not kept. Gone now: TONE, WORD (secret).\n",
    );
    expect(out).toMatch(/add --env TONE=\.\.\. --secret WORD to the same deploy\.$/mu);
  });

  it("puts the server's refusal of a value that it no longer has into words", async () => {
    const { plane, deploy } = await setup();
    const detail = { names: ["WORD"], revision: 1, reason: "released" };
    plane.refusal = {
      status: 400,
      error: { code: "secret_unavailable", message: "Send the value in `secrets`.", detail },
    };
    const { code, err } = await deploy();
    expect(code).toBe(1);
    expect(err).toContain("Nothing was deployed. WORD got its value with an earlier deploy");
    expect(err).toContain("a version that never ran keeps none.");
    expect(err).toContain("with --secret WORD.");
    expect(err).toContain("start over with omega deploy teardown.");
    expect(err).not.toContain("`secrets`");
    expect(plane.creates).toHaveLength(1);
  });

  it("that is given some sends these alone, as before, and names what falls away", async () => {
    const { plane, deploy } = await setup();
    plane.atOnce = true; // no wait between the reads
    plane.change({ env: { TONE: "a", BYHAND: "b" }, secretRefs: ["SHOP_KEY", "WORD"] });
    const first = await deploy("--env", "TONE=c", "--env", "BYHAND=d", "--secret", "WORD");
    expect(plane.serves).toEqual({ env: { TONE: "c", BYHAND: "d" }, secretRefs: ["WORD"] });
    expect(first.out).toContain(
      "  Not passed any more, so gone now: SHOP_KEY (secret).\n  To get it back, add --secret SHOP_KEY to the same deploy, or go back to revision 1: omega deploy rollback 1 --control-plane ",
    );
    expect(first.out).toContain("one that came from a .env file has to come from there again.");
    const second = await deploy("--env", "TONE=c");
    expect(plane.serves).toEqual({ env: { TONE: "c" }, secretRefs: [] });
    expect(second.out).toContain(
      "  Not passed any more, so gone now: BYHAND, WORD (secret).\n  To get them back, add --env BYHAND=... --secret WORD to the same deploy, or go back to revision 2: ",
    );
    expect((await deploy("--env", "TONE=d", "--env", "NEW=e")).text).not.toContain("Not passed");
  });

  it("counts --no-studio as given, and never names the setting that it travels as", async () => {
    const { plane, deploy } = await setup();
    plane.atOnce = true; // no wait between the reads
    plane.change(TONE);
    const { out } = await deploy("--no-studio");
    expect(plane.serves).toEqual({ env: { OMEGA_SERVE_NO_STUDIO: "1" }, secretRefs: [] });
    expect(out).toContain("  Not passed any more, so gone now: TONE, WORD (secret).\n");
    for (const options of [[], ["--env", "TONE=b"]])
      expect((await deploy(...options)).text).not.toMatch(/NO_STUDIO|Kept|passed/u);
  });

  it("counts what the project's own langgraph.json gives as given", async () => {
    const { plane, deploy, file } = await setup();
    const graphs = { agent: "./agent.mjs:graph" };
    await file("langgraph.json", JSON.stringify({ graphs, env: { TONE: "from the file" } }));
    plane.change({ env: { TONE: "a", ONCE: "b" } });
    expect((await deploy()).out).toContain(
      "  Not passed any more, so gone now: ONCE.\n  To get it back, add --env ONCE=... to the same deploy, or",
    );
    expect(plane.serves!.env).toEqual({ TONE: "from the file" });
    await file("langgraph.json", JSON.stringify({ graphs, env: ".env" }));
    await file(".env", "WORD=synthetic-word\n");
    plane.change(TONE);
    const { out, text } = await deploy();
    expect(out).toContain("  Not passed any more, so gone now: TONE.\n");
    expect(out).not.toContain("--secret takes a value"); // no secret is gone
    expect(text).not.toContain("synthetic-word");
  });

  it("says the same as fields with --json, and nothing where nothing is to be said", async () => {
    const { plane, deploy } = await setup();
    plane.atOnce = true; // no wait between the reads
    const told = async (...options: string[]) => {
      const { kept, gone, notPassed } = JSON.parse((await deploy("--json", ...options)).out);
      return { kept, gone, notPassed };
    };
    expect(await told()).toEqual({});
    plane.change(TONE);
    const both = { settings: ["TONE"], secrets: ["WORD"] };
    expect(await told()).toEqual({ kept: { fromRevision: 2, ...both } });
    expect(await told("--secret", "WORD")).toEqual({
      notPassed: { settings: ["TONE"], secrets: [] },
    });
    plane.change(TONE);
    plane.keeps = false;
    expect(await told()).toEqual({ gone: { fromRevision: 5, ...both } });
  });

  it("names the settings too where a new version is live at once", async () => {
    const { plane, deploy } = await setup();
    plane.atOnce = true;
    plane.change(TONE);
    expect((await deploy()).out).toContain("  Kept from revision 1: TONE, WORD (secret)");
    expect(plane.requests).toEqual(["POST "]);
  });

  it("compares nothing when the server knows the key and made nothing new", async () => {
    const { plane, deploy } = await setup();
    plane.change(TONE);
    plane.change({ env: { BYHAND: "b" } });
    plane.accepted = 200;
    plane.atOnce = true;
    for (const options of [[], ["--env", "NEW=c"]])
      expect((await deploy(...options)).text).not.toMatch(/Kept|passed|Gone/u);
  });

  it("never sends back what an answer shows as a value, whatever it is given", async () => {
    const { plane, deploy } = await setup();
    plane.atOnce = true; // no wait between the reads
    const given = [[], ["--no-studio"], ["--env", "NEW=plain-value-c"], ["--secret", "WORD"]];
    for (const keeps of [true, false])
      for (const options of given) {
        plane.keeps = keeps;
        plane.change(TONE);
        await deploy(...options);
      }
    expect(plane.creates.map(({ env, secretRefs }) => ({ env, secretRefs }))).toEqual(
      [0, 1].flatMap(() => [
        { env: undefined, secretRefs: undefined },
        { env: { OMEGA_SERVE_NO_STUDIO: "1" }, secretRefs: [] },
        { env: { NEW: "plain-value-c" }, secretRefs: [] },
        { env: {}, secretRefs: ["WORD"] },
      ]),
    );
  });

  it("has another key than the create of the same files that clears the settings", async () => {
    const { plane, deploy } = await setup();
    await deploy();
    const clears = { ...plane.creates[0], env: {}, secretRefs: [] } as DeploymentCreateRequest;
    expect(plane.keys[0]).toMatch(/^omega-deploy-[0-9a-f]{40}$/u);
    expect(plane.keys[0]).not.toBe(deploymentIdempotencyKey(clears));
  });
});
