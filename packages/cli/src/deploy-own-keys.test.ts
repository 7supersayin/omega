// A key file that lies in the project, as a person sees it with `omega deploy`: judged by what arrives at the other end.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { readTar } from "@omega/agent-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deployCommand } from "./deploy-command.js";
import {
  API_KEY,
  capture,
  fakePlatform,
  SECRET_KEY,
  type Fake,
} from "./deploy-platform-fixture.js";

vi.setConfig({ testTimeout: 30_000 });
const FIXTURE = fileURLToPath(
  new URL("../../agent-server/fixtures/serve-fixture", import.meta.url),
);
const TOKEN = ["made", "up", "management", "token", "01"].join("-");
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function person() {
  const home = await mkdtemp(path.join(tmpdir(), "omega-own-keys-")),
    project = path.join(home, "project"),
    fake = await fakePlatform();
  cleanups.push(fake.close, () => rm(home, { recursive: true, force: true }));
  await cp(FIXTURE, project, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    OMEGA_PLATFORM_FA_URL: fake.origin,
    OMEGA_HOME: path.join(home, "omega"),
  };
  return {
    home,
    project,
    fake,
    env,
    put: async (name: string, text: string) => {
      const file = path.join(project, name);
      await writeFile(file, text, { mode: 0o600 });
      return file;
    },
    run: async (...args: string[]) => {
      const seen = capture(env);
      const code = await deployCommand(args, seen.io);
      return { ...seen, code };
    },
  };
}

/** The files of the last create, as they arrived. */
function arrived(fake: Fake) {
  const create = fake.platform.filter((item) => item.method === "POST").at(-1)!;
  const { bundle } = JSON.parse(create.body) as { bundle: { data: string } };
  const files = readTar(gunzipSync(Buffer.from(bundle.data, "base64")));
  return {
    names: files.map((file) => file.path),
    text: files.map((file) => file.data.toString("utf8")).join("\n"),
  };
}

const leftOut = (name: string) =>
  `Left out: ${name}. It holds a key that you sign in with. If this project was deployed before, make a new key, to be safe.`;

describe("a key file in the project", () => {
  for (const [target, lines, connection] of [
    ["the platform", [API_KEY, SECRET_KEY], () => ["--platform"]],
    ["a control plane", [TOKEN], (origin: string) => ["--control-plane", `${origin}/cp`]],
  ] as const)
    it(`does not go along to ${target}, nor does a copy, and the deploy goes on`, async () => {
      const { fake, project, put, run } = await person();
      const file = await put("my-keys.txt", `${lines.join("\n")}\n`);
      await put("old-keys.txt", lines.join("\r\n"));
      for (const given of [
        ["--token-file", file],
        [`--token-file=${file}`, "--json"],
      ]) {
        const { code, out, err, text } = await run(
          ...["--project", project],
          ...connection(fake.origin),
          ...given,
        );
        expect(code, text()).toBe(0);
        const sent = arrived(fake);
        expect(sent.names).toContain("omega.studio.json");
        expect(sent.names.filter((name) => name.includes("keys"))).toEqual([]);
        expect(err).toContain(leftOut("my-keys.txt"));
        expect(err).toContain(leftOut("old-keys.txt"));
        for (const line of lines) {
          expect(sent.text).not.toContain(line);
          expect(text()).not.toContain(line);
        }
        if (given.includes("--json"))
          expect(JSON.parse(out.join("\n"))).toMatchObject({ status: "live" });
      }
    });

  it("is packed inside another file, and said without a reason, because the agent may need that file", async () => {
    const { fake, project, put, run } = await person();
    const file = await put("my-keys.txt", `${API_KEY}\n${SECRET_KEY}\n`);
    await put("settings.txt", `tone = calm\nkey = ${SECRET_KEY}\n`);
    await put("secret-line.txt", `${SECRET_KEY}\n`);
    await put("turned.txt", `${SECRET_KEY}\n${API_KEY}\n`);
    const { code, err, text } = await run("--project", project, "--platform", "--token-file", file);
    expect(code).toBe(0);
    for (const name of ["settings.txt", "secret-line.txt", "turned.txt"]) {
      expect(arrived(fake).names).toContain(name);
      expect(err).toContain(
        `Warning: ${name} holds a key that you sign in with, and it is packed. Take the key out of it: whoever can read the agent's files could use it.`,
      );
    }
    expect(text()).not.toContain(SECRET_KEY);
  });

  it("stays out of a bundle that is only written, by the file a saved target or the environment names", async () => {
    const { home, project, env, put, run } = await person();
    const saved = await put("saved.txt", `${TOKEN}\n`);
    env.OMEGA_RUNS_TOKEN_FILE = await put("runs.txt", "made-up-run-token-0001\n");
    const plane = ["--control-plane", "http://127.0.0.1:9", "--token-file", saved];
    expect((await run("target", "add", "own", ...plane)).code).toBe(0);
    const out = path.join(home, "bundle.tgz");
    const { code, err, text } = await run("bundle", "--project", project, "--out", out);
    expect(code, text()).toBe(0);
    expect(err).toContain(leftOut("runs.txt"));
    expect(err).toContain(leftOut("saved.txt"));
    const names = readTar(gunzipSync(await readFile(out))).map((file) => file.path);
    expect(names).toContain("omega.studio.json");
    expect(names).not.toContain("saved.txt");
    expect(names).not.toContain("runs.txt");
  });
});
