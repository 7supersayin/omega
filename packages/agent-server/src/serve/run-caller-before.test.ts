/** Who already used an app goes on after the update: real front, Studio and worker on a store that an earlier version left. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  startAgentServer,
  type AgentServerHandle,
  type AgentServerOptions,
} from "./agent-server.js";

const SCRATCH = fileURLToPath(new URL("../../.omega/", import.meta.url));
const ENTRY = `
import { agent, createOmega, InMemoryTraceSink, SqliteMemoryStore, tool } from "@omega/core";
import { functionModel } from "@omega/core/testing";
const whom = tool({
  name: "whom", description: "Says whom the run is for.", inputSchema: {},
  execute: async (_input, context) => ({ userId: context.userId ?? null, sessionId: context.sessionId ?? null, signedIn: context.metadata?.["omega:caller"] ?? null })
});
const model = functionModel({ id: "scripted", respond: async (request) => {
  const said = request.messages.filter((message) => message.role === "tool").at(-1);
  if (said !== undefined) return typeof said.content === "string" ? said.content : JSON.stringify(said.content);
  return { content: "", toolCalls: [{ id: "call", name: "whom", arguments: {} }] };
} });
export const desk = agent({ id: "desk", name: "Desk", instructions: "Say whom you work for.", model: "scripted", tools: [whom], memory: { enabled: true, scopes: ["user", "session"], writeUserMessages: true } });
export const app = createOmega({ agents: [desk], providers: [model], memory: await SqliteMemoryStore.open(new URL("./memory.sqlite", import.meta.url).pathname), trace: new InMemoryTraceSink() });
`;

/** The project's sign-in returns an id alone, as many do. */
const authenticate: AgentServerOptions["authenticate"] = ({ headers }) => {
  const id = String(headers.authorization).slice("Bearer ".length);
  return id.startsWith("no") ? null : { kind: "user", id };
};

/** The word that lets every caller name everybody, as every earlier version did. */
const FOR_ALL: AgentServerOptions["auth"] = { "*": () => ({ allow: true, actsForUsers: true }) };

let dir: string;
let storePath: string;
const servers: AgentServerHandle[] = [];
beforeAll(() => mkdir(SCRATCH, { recursive: true }));
const project = async (manifest: object = {}): Promise<void> => {
  dir = await mkdtemp(path.join(SCRATCH, "run-caller-before-"));
  storePath = path.join(dir, "runs.sqlite");
  await writeFile(path.join(dir, "app.mjs"), ENTRY);
  const entry = { id: "desk", kind: "agent", module: "./app.mjs", export: "desk" };
  await writeFile(
    path.join(dir, "omega.studio.json"),
    JSON.stringify({ name: "before", entries: [entry], ...manifest }),
  );
};
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  vi.restoreAllMocks();
});
const folders: string[] = [];
afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

async function serve(
  more: Partial<AgentServerOptions> = {},
): Promise<{ server: AgentServerHandle; lines: string[] }> {
  const lines: string[] = [];
  const write = vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    lines.push(String(text));
    return true;
  });
  const server = await startAgentServer({
    projectPath: dir,
    port: 0,
    token: "synthetic-before-token-0000000000000000",
    storePath,
    env: { ...process.env, OMEGA_RUN_SOURCE: "check" },
    authenticate,
    ...more,
  } as AgentServerOptions);
  servers.push(server);
  write.mockRestore();
  return {
    server,
    lines: lines.filter(
      (line) =>
        /names? |signed-in|has run for|checks? whom/.test(line) && !line.includes("NODE_OPTIONS"),
    ),
  };
}

const stop = async (server: AgentServerHandle): Promise<void> => {
  servers.splice(servers.indexOf(server), 1);
  await server.close();
};

const send = async (
  server: AgentServerHandle,
  who: string,
  body: object,
  on = "",
): Promise<{ status: number; json: any }> => {
  const response = await fetch(new URL(`/studio/v1${on}/runs`, `${server.url}/`), {
    method: "POST",
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    body: JSON.stringify({
      input: "The meeting is on Tuesday.",
      ...(on === "" ? { entry: "desk" } : {}),
      ...body,
    }),
  });
  return { status: response.status, json: await response.json() };
};
const said = ({ json }: { json: any }) => JSON.parse(json.output.content ?? json.output);

/** Leaves the store as an earlier version did: no word of who signed in on its runs, and nothing written down about names. */
function asBefore(change: (db: DatabaseSync) => void = () => undefined): void {
  const db = new DatabaseSync(storePath);
  try {
    db.exec(`DROP TABLE studio_name_uses; DROP TABLE studio_name_mark; DELETE FROM studio_meta WHERE key LIKE 'names%';
      UPDATE studio_runs SET input_json = json_remove(input_json, '$.metadata."omega:caller"')`);
    change(db);
  } finally {
    db.close();
  }
}

/** What people and a shop's program did with the app before the update. */
async function used(manifest?: object): Promise<void> {
  await project(manifest);
  folders.push(dir);
  const { server } = await serve({ auth: FOR_ALL });
  const { json: thread } = await await fetch(new URL("/studio/v1/threads", `${server.url}/`), {
    method: "POST",
    headers: { authorization: "Bearer c-3", "content-type": "application/json" },
    body: JSON.stringify({ entryId: "desk" }),
  }).then(async (response) => ({ json: await response.json() }));
  for (const [who, body, on] of [
    ["a-1", { userId: "ada@shop.test", sessionId: "tuesday" }, ""],
    ["c-3", { userId: "cleo@shop.test" }, `/threads/${thread.id}`],
    ["shop", { userId: "one" }, ""],
    ["shop", { userId: "two" }, ""],
    ["shop", { userId: "three" }, ""],
  ] as const)
    expect((await send(server, who, body, on)).status).toBe(200);
  await stop(server);
}

const REFUSED = {
  status: 403,
  json: { error: { code: "forbidden", details: { field: "userId" } } },
};

describe("after the update", () => {
  it("whoever sent another name than the sign-in returns goes on, a program that ran for others too, and nobody new", async () => {
    await used();
    asBefore();
    const { server, lines } = await serve();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("2 of 2 signed-in people were named in another way");
    expect(lines[1]).toContain('"shop" has run for 3 people');
    const go = async (who: string, userId: string) =>
      said(await send(server, who, { userId })).userId;
    expect(await go("a-1", "ada@shop.test")).toBe("ada@shop.test");
    expect(await go("shop", "somebody-new")).toBe("somebody-new");
    for (const who of ["b-2", "c-3"])
      expect(await send(server, who, { userId: "ada@shop.test" })).toMatchObject(REFUSED);
    expect(await send(server, "d-4", { userId: "dora@shop.test" })).toMatchObject(REFUSED);
    expect(said(await send(server, "a-1", { sessionId: "tuesday" })).sessionId).toBe("tuesday");
    expect(said(await send(server, "b-2", { sessionId: "tuesday" })).sessionId).not.toBe("tuesday");
  }, 120_000);

  it("goes on too whose runs retention has deleted, by the receipts and the project's memory", async () => {
    await used();
    const old = "2020-01-01T00:00:00.000Z";
    asBefore((db) => {
      db.exec(
        "DELETE FROM studio_runs WHERE json_extract(input_json, '$.userId') = 'cleo@shop.test'",
      );
      db.prepare("UPDATE studio_runs SET created_at = ?, started_at = ?, updated_at = ?").run(
        old,
        old,
        old,
      );
      db.prepare("UPDATE omega_workflow_runs SET updated_at = ?").run(old);
    });
    const first = await serve();
    for (const [who, userId] of [
      ["c-3", "cleo@shop.test"],
      ["a-1", "ada@shop.test"],
    ] as const)
      expect((await send(first.server, who, { userId })).status, who).toBe(200);
    await stop(first.server);
    // The first start wrote the names down before it deleted the old runs.
    const db = new DatabaseSync(storePath);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM studio_runs WHERE created_at = ?").get(old),
    ).toEqual({ n: 0 });
    db.close();
    const { server } = await serve();
    expect((await send(server, "a-1", { userId: "ada@shop.test" })).status).toBe(200);
    expect(await send(server, "b-2", { userId: "ada@shop.test" })).toMatchObject(REFUSED);
  }, 120_000);

  it("only names the sign-in returns count where the project says so, in its file or in its handler", async () => {
    await used({ auth: { actsForUsers: false } });
    asBefore();
    const closed = await serve();
    expect(closed.lines).toEqual([]);
    for (const [who, userId] of [
      ["a-1", "ada@shop.test"],
      ["shop", "one"],
    ] as const)
      expect(await send(closed.server, who, { userId })).toMatchObject(REFUSED);
    await stop(closed.server);
    const forShop: AgentServerOptions["auth"] = {
      "*": ({ principal }) => ({
        allow: true,
        ...(principal.kind === "user" && principal.id === "shop" ? { actsForUsers: true } : {}),
      }),
    };
    const { server } = await serve({ auth: forShop });
    expect((await send(server, "shop", { userId: "one" })).status).toBe(200);
    expect(await send(server, "a-1", { userId: "ada@shop.test" })).toMatchObject(REFUSED);
  }, 120_000);

  it("a run that waits still tells its tools who signed in, when another server starts it", async () => {
    await project();
    folders.push(dir);
    const first = await serve();
    const waiting = await fetch(new URL("/studio/v1/runs", `${first.server.url}/`), {
      method: "POST",
      headers: {
        authorization: "Bearer a-1",
        "content-type": "application/json",
        prefer: "respond-async",
      },
      body: JSON.stringify({
        entry: "desk",
        input: "hello",
        afterSeconds: 4,
        metadata: { "omega:caller": { kind: "user", id: "b-2" } },
      }),
    });
    const { id, status } = (await waiting.json()) as { id: string; status: string };
    expect(status).toBe("queued");
    await stop(first.server);
    const { server } = await serve();
    await vi.waitFor(
      async () => {
        const response = await fetch(new URL(`/studio/v1/runs/${id}`, `${server.url}/`), {
          headers: { authorization: "Bearer a-1" },
        });
        const json = (await response.json()) as { status: string; policy: object };
        expect(json.status).toBe("succeeded");
        expect(said({ json })).toMatchObject({ signedIn: { kind: "user", id: "a-1" } });
        expect(json.policy).not.toHaveProperty("signedIn");
      },
      { timeout: 30_000, interval: 300 },
    );
  }, 120_000);

  it("runs of this version prove nothing for a later start, whatever the project allowed then", async () => {
    await project();
    folders.push(dir);
    const open = await serve({ auth: FOR_ALL });
    for (const userId of ["one", "two", "three"])
      expect((await send(open.server, "b-2", { userId })).status).toBe(200);
    await stop(open.server);
    // Also when the older version ran in between, which writes no table.
    for (const between of [
      () => undefined,
      () => {
        const db = new DatabaseSync(storePath);
        db.exec("DROP TABLE studio_name_mark");
        db.close();
      },
    ]) {
      between();
      const { server } = await serve();
      expect(await send(server, "b-2", { userId: "one" })).toMatchObject(REFUSED);
      await stop(server);
    }
  }, 120_000);
});
