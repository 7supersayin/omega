/** Whom a run is for when a signed-in caller starts it: real front, Studio and worker, made-up people. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startAgentServer, type AgentServerHandle } from "./agent-server.js";
import { mayActForUsers, noteRunCallerDecision } from "./auth/run-caller.js";

const SCRATCH = fileURLToPath(new URL("../../.omega/", import.meta.url));
const TOKEN = "synthetic-run-caller-token-000000000000000000";
const ENTRY = `
import { agent, agentStep, approvalStep, createOmega, defineWorkflow, InMemoryMemoryStore, InMemoryTraceSink, inputStep, outputStep, tool, workflowEdge } from "@omega/core";
import { functionModel } from "@omega/core/testing";
const whom = tool({
  name: "whom", description: "Says whom the run is for.", inputSchema: {},
  execute: async (_input, context) => ({
    userId: context.userId ?? null, workspaceId: context.workspaceId ?? null, sessionId: context.sessionId ?? null,
    signedIn: context.metadata?.["omega:caller"] ?? null, note: context.metadata?.note ?? null
  })
});
const model = functionModel({ id: "scripted", respond: async (request) => {
  const said = request.messages.filter((message) => message.role === "tool").at(-1);
  if (said !== undefined) return typeof said.content === "string" ? said.content : JSON.stringify(said.content);
  return { content: "", toolCalls: [{ id: "call", name: "whom", arguments: {} }] };
} });
export const desk = agent({ id: "desk", name: "Desk", instructions: "Say whom you work for.", model: "scripted", tools: [whom], memory: { enabled: true, scopes: ["user", "session"], writeUserMessages: true } });
export const app = createOmega({ agents: [desk], providers: [model], memory: new InMemoryMemoryStore(), trace: new InMemoryTraceSink() });
export const gate = defineWorkflow({
  id: "gate", name: "Gate", steps: [inputStep("input"), approvalStep("ask", { required: true, reason: "Go on?" }), agentStep("desk", desk), outputStep("output")],
  edges: [workflowEdge("input", "ask"), workflowEdge("ask", "desk"), workflowEdge("desk", "output")]
});
`;
const AUTH = `
const people = {
  ada: { id: "ada", attributes: { workspaceId: "north" } },
  bo: { id: "bo", attributes: { workspaceId: ["south", "east"] } },
  shop: { id: "shop" },
  zoe: { id: "zoë" },
  mia: { id: "m-1", attributes: { email: "Mia@Shop.test", workspaces: Array.from({ length: 1000 }, (_, at) => "room-" + at) } },
  kim: { id: "k-1", attributes: { email: "bo", email_verified: false, role: "ada", managerId: "ada" } }
};
const actsForUsers = ({ principal }) => (principal.id === "shop" ? { allow: true, actsForUsers: true } : { allow: true });
export const auth = {
  authenticate: ({ headers }) => {
    const person = people[headers.authorization?.slice("Bearer ".length)];
    return person === undefined ? null : { kind: "user", ...person };
  },
  auth: { runs: actsForUsers, threads: actsForUsers }
};
`;

interface Answer {
  readonly status: number;
  // biome-ignore lint/suspicious/noExplicitAny: the answers of a dozen routes
  readonly json: any;
  readonly text: string;
}

/** A served project; with `signIn`, its own sign-in decides who calls. */
async function serve(dir: string, signIn: boolean): Promise<AgentServerHandle> {
  const entry = { module: "./app.mjs" };
  await writeFile(
    path.join(dir, "omega.studio.json"),
    JSON.stringify({
      name: "run-caller",
      entries: [
        { id: "desk", kind: "agent", ...entry, export: "desk" },
        { id: "gate", kind: "workflow", ...entry, export: "gate" },
      ],
      ...(signIn ? { auth: { path: "./auth.mjs:auth" } } : {}),
    }),
  );
  return startAgentServer({
    projectPath: dir,
    port: 0,
    token: TOKEN,
    storePath: path.join(dir, "runs.sqlite"),
    env: { ...process.env, OMEGA_RUN_SOURCE: "check" },
  });
}

const callsTo =
  (server: AgentServerHandle) =>
  async (
    who: string,
    method: string,
    route: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Answer> => {
    const response = await fetch(new URL(route, `${server.url}/`), {
      method,
      headers: { authorization: `Bearer ${who}`, "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined; // an event stream
    }
    return { status: response.status, json, text };
  };

/** What the agent's tool said of its run; a fork answers with the run and its plan. */
function said({ json }: Answer) {
  const { output } = json.run ?? json;
  return JSON.parse(output.content ?? output.desk?.content ?? output);
}

const REFUSED = {
  status: 403,
  json: { error: { code: "forbidden", details: { field: "userId" } } },
};

let dir: string;
beforeAll(async () => {
  await mkdir(SCRATCH, { recursive: true });
  dir = await mkdtemp(path.join(SCRATCH, "run-caller-"));
  await writeFile(path.join(dir, "app.mjs"), ENTRY);
  await writeFile(path.join(dir, "auth.mjs"), AUTH);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("a run that a signed-in caller starts", () => {
  let server: AgentServerHandle;
  let call: ReturnType<typeof callsTo>;
  /** Runs and threads that the deployment's token made before the project had a sign-in. */
  const earlier: Record<
    | "named"
    | "nameless"
    | "session"
    | "waiting"
    | "unsigned"
    | "namedThread"
    | "workspace"
    | "gateThread",
    string
  > = {
    named: "",
    nameless: "",
    session: "",
    waiting: "",
    unsigned: "",
    namedThread: "",
    workspace: "",
    gateThread: "",
  };

  beforeAll(async () => {
    const before = await serve(dir, false);
    try {
      const token = callsTo(before);
      const start = async (body: Record<string, unknown>, on = "") =>
        (await token(TOKEN, "POST", `/studio/v1${on}/runs`, { input: "hello", ...body })).json;
      earlier.named = (await start({ entry: "desk", userId: "bo" })).id;
      earlier.session = (await start({ entry: "desk", sessionId: "tuesday" })).id;
      earlier.workspace = (await start({ entry: "desk", workspaceId: "south" })).id;
      const waiting = await start({ entry: "gate", userId: "bo" });
      expect(waiting.status).toBe("waiting");
      earlier.waiting = waiting.id;
      earlier.unsigned = (await start({ entry: "gate" })).id;
      const make = async (entryId = "desk"): Promise<string> =>
        (await token(TOKEN, "POST", "/studio/v1/threads", { entryId })).json.id;
      earlier.gateThread = await make("gate");
      await start({ userId: "bo" }, `/threads/${earlier.gateThread}`);
      earlier.namedThread = await make();
      await start({ userId: "bo" }, `/threads/${earlier.namedThread}`);
      earlier.nameless = (await start({}, `/threads/${await make()}`)).id;
    } finally {
      await before.close();
    }
    server = await serve(dir, true);
    call = callsTo(server);
  }, 60_000);
  afterAll(() => server.close());

  const thread = async (who: string): Promise<string> =>
    (await call(who, "POST", "/studio/v1/threads", { entryId: "desk" })).json.id;
  const runs = async (): Promise<number> =>
    (await call("shop", "GET", "/studio/v1/runs?limit=1")).json.total;

  it("is for the caller who names itself, and for nobody where no user is named", async () => {
    const signedIn = { kind: "user", id: "ada" };
    for (const userId of [undefined, "ada"]) {
      const run = await call("ada", "POST", "/studio/v1/runs", {
        entry: "desk",
        input: "hello",
        userId,
      });
      expect(said(run)).toMatchObject({ userId: userId ?? null, signedIn });
      const { json } = await call("ada", "GET", `/studio/v1/runs/${run.json.id}`);
      expect(json.startedBy).toEqual({ kind: "api", name: "ada", ...(userId && { userId }) });
      const route = `/studio/v1/threads/${await thread("ada")}/runs`;
      const on = await call("ada", "POST", route, { input: "hello", userId });
      expect(said(on)).toMatchObject({ userId: userId ?? null, signedIn });
    }
  });

  it("keeps its thread's memory for everybody on the thread, unless it names a user", async () => {
    for (const userId of [undefined, "ada"]) {
      const route = `/studio/v1/threads/${await thread("ada")}/runs`;
      await call("ada", "POST", route, { input: "The meeting is on Tuesday.", userId });
      const { id } = (await call("bo", "POST", route, { input: "hello" })).json;
      const { json } = await call("bo", "GET", `/studio/v1/runs/${id}/memory`);
      const kept = json.records.some(({ content }: { content: string }) =>
        content.includes("Tuesday"),
      );
      expect(kept).toBe(userId === undefined);
    }
  });

  it("does not start for another user, on any route, and the answer says nothing of that user", async () => {
    const own = await thread("ada");
    const body = { input: "hello", userId: "bo" };
    const before = await runs();
    for (const [route, sent] of [
      ["/studio/v1/runs", { entry: "desk", ...body }],
      ["/studio/v1/runs/stream", { entry: "desk", ...body }],
      ["/studio/v1/runs/batch", { runs: [{ entry: "desk", ...body }] }],
      [`/studio/v1/threads/${own}/runs`, body],
      [`/studio/v1/threads/${own}/runs/stream`, body],
      ["/studio/v1/threads/not-there-yet/runs", { ...body, entry: "desk", ifNotExists: "create" }],
    ] as const) {
      const known = await call("ada", "POST", route, sent);
      expect(known, route).toMatchObject(REFUSED);
      for (const way of [
        "Leave userId out",
        "attributes.email",
        '({ principal }) => principal.id === "ada" ? { allow: true, actsForUsers: true } : { allow: true }',
      ])
        expect(known.json.error.message, "names the way out").toContain(way);
      const unknown = JSON.parse(JSON.stringify(sent).replaceAll('"bo"', '"nobody-here"'));
      expect((await call("ada", "POST", route, unknown)).text, route).toBe(known.text);
    }
    expect(await runs()).toBe(before);
  });

  it("is for every name that the sign-in returned for the caller", async () => {
    const start = (who: string, body: object) =>
      call(who, "POST", "/studio/v1/runs", { entry: "desk", input: "hello", ...body });
    for (const userId of ["m-1", "Mia@Shop.test", "mia@shop.test"])
      expect(said(await start("mia", { userId }))).toMatchObject({ userId });
    expect(said(await start("mia", { workspaceId: "room-999" }))).toMatchObject({
      workspaceId: "room-999",
    });
    // What it returned as not checked, or as something else than a name, is no name.
    for (const userId of ["bo", "ada"])
      expect(await start("kim", { userId })).toMatchObject(REFUSED);
  });

  it("starts nothing of a batch in which one run is for another user", async () => {
    const before = await runs();
    const batch = {
      runs: [
        { input: "hello", entry: "desk" },
        { input: "hello", entry: "desk", userId: "bo" },
      ],
    };
    expect(await call("ada", "POST", "/studio/v1/runs/batch", batch)).toMatchObject(REFUSED);
    expect(await runs()).toBe(before);
  });

  it("names only a workspace that the sign-in names", async () => {
    const start = (who: string, workspaceId: string) =>
      call(who, "POST", "/studio/v1/runs", { entry: "desk", input: "hello", workspaceId });
    expect(said(await start("ada", "north"))).toMatchObject({ workspaceId: "north" });
    expect(said(await start("bo", "east"))).toMatchObject({ workspaceId: "east" });
    for (const [who, workspace] of [
      ["ada", "south"],
      ["shop-less", "north"],
    ] as const) {
      const refused = await start(who, workspace);
      expect(refused.status).toBe(who === "ada" ? 403 : 401);
      if (who === "ada") expect(refused.json.error.details).toEqual({ field: "workspaceId" });
    }
  });

  it("has a session of its own for each caller who names one, the same each time", async () => {
    const session = async (who: string, sessionId: string): Promise<string> =>
      said(await call(who, "POST", "/studio/v1/runs", { entry: "desk", input: "hello", sessionId }))
        .sessionId;
    const ada = await session("ada", "tuesday");
    expect(ada).toMatch(/^tuesday~[0-9a-f]{32}$/);
    expect(await session("ada", "tuesday")).toBe(ada);
    expect(await session("ada", ada)).toBe(ada);
    expect(await session("bo", "tuesday")).not.toBe(ada);
    expect(await session("bo", ada)).not.toBe(ada);
    const long = await session("ada", "x".repeat(300));
    expect(long.length).toBeLessThan(120);
    expect(await session("ada", `${"x".repeat(299)}y`)).not.toBe(long);
  });

  it("stays in the session of its thread", async () => {
    const own = await thread("ada");
    for (const body of [{}, { sessionId: own }]) {
      const run = await call("ada", "POST", `/studio/v1/threads/${own}/runs`, {
        input: "hello",
        ...body,
      });
      expect(said(run).sessionId).toBe(own);
    }
  });

  it("tells its tools who signed in, in chat and on the other protocols too", async () => {
    const own = await thread("zoe");
    const text = "hello";
    const message = {
      kind: "message",
      role: "user",
      messageId: "m1",
      parts: [{ kind: "text", text }],
    };
    const rpc = (method: string, params: unknown) => ({ jsonrpc: "2.0", id: 1, method, params });
    const mcp = {
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    };
    for (const [route, body, headers] of [
      [`/studio/v1/threads/${own}/chat/messages`, { message: text }, {}],
      ["/runs/wait", { assistant_id: "desk", input: text }, {}],
      ["/a2a/desk", rpc("message/send", { message }), {}],
      ["/mcp", rpc("tools/call", { name: "desk", arguments: { input: text } }), mcp],
    ] as const) {
      const before = await runs();
      const { status } = await call("zoe", "POST", route, body, headers);
      expect(status, route).toBeLessThan(300);
      expect(await runs(), route).toBe(before + 1);
      const [last] = (await call("zoe", "GET", "/studio/v1/runs?limit=1")).json.runs;
      await vi.waitFor(async () => {
        const run = await call("zoe", "GET", `/studio/v1/runs/${last.id}`);
        expect(said(run), route).toMatchObject({
          userId: null,
          signedIn: { kind: "user", id: "zoë" },
        });
      }, 10_000);
    }
  });

  it("is for whom the project lets a caller name", async () => {
    const run = await call("shop", "POST", "/studio/v1/runs", {
      entry: "desk",
      input: "hello",
      userId: "bo",
      workspaceId: "south",
      sessionId: "tuesday",
    });
    expect(said(run)).toMatchObject({
      userId: "bo",
      workspaceId: "south",
      sessionId: "tuesday",
      signedIn: { kind: "user", id: "shop" },
    });
    const unnamed = await call("shop", "POST", "/studio/v1/runs", {
      entry: "desk",
      input: "hello",
    });
    expect(said(unnamed)).toMatchObject({ userId: null });
  });

  it("tells its tools who signed in, whatever the request says of that", async () => {
    const metadata = { note: "kept", "omega:caller": { kind: "user", id: "bo" } };
    const run = await call("ada", "POST", "/studio/v1/runs", {
      entry: "desk",
      input: "hello",
      metadata,
    });
    expect(said(run)).toMatchObject({ note: "kept", signedIn: { kind: "user", id: "ada" } });
    const header = { "x-omega-run-caller": "of-the-client" };
    const other = await call(
      "ada",
      "POST",
      "/studio/v1/runs",
      { entry: "desk", input: "hello" },
      header,
    );
    expect(said(other)).toMatchObject({ signedIn: { kind: "user", id: "ada" } });
  });

  it("is for the caller when it starts from another user's stored run, whose memory stays closed", async () => {
    const memory = async (who: string, id: string) =>
      (await call(who, "GET", `/studio/v1/runs/${id}/memory`)).status;
    for (const id of [earlier.named, earlier.session]) {
      const [first] = (await call("ada", "GET", `/studio/v1/runs/${id}`)).json.checkpoints;
      for (const [route, body] of [
        [`/studio/v1/runs/${id}/rerun`, {}],
        [`/studio/v1/runs/${id}/fork`, { checkpointId: first.id }],
      ] as const) {
        const started = await call("ada", "POST", route, body);
        const userId = id === earlier.named ? "ada" : null;
        expect(said(started), route).toMatchObject({
          userId,
          signedIn: { kind: "user", id: "ada" },
        });
        expect(said(started).sessionId, route).not.toBe("tuesday");
      }
      expect(await memory("ada", id)).toBe(403);
      for (const [method, route, body] of [
        ["POST", "", { content: "A note." }],
        ["DELETE", "/one", undefined],
      ] as const) {
        const refused = await call("ada", method, `/studio/v1/runs/${id}/memory${route}`, body);
        expect(refused.status, method).toBe(403);
      }
    }
    const newest = async () =>
      (await call("ada", "GET", "/studio/v1/runs?limit=1")).json.runs[0].id;
    const edit = await call("ada", "POST", `/studio/v1/threads/${earlier.namedThread}/state`, {
      asNode: "desk",
    });
    expect(edit.status).toBe(201);
    expect([await memory("ada", await newest()), await memory("bo", await newest())]).toEqual([
      200, 403,
    ]);
    expect(await memory("bo", earlier.named)).toBe(200);
    expect(await memory("ada", earlier.nameless)).toBe(200);
  });

  it("goes on for the caller who edited the state of another user's thread", async () => {
    const newest = async () =>
      (await call("ada", "GET", "/studio/v1/runs?limit=1")).json.runs[0].id;
    const edit = await call("ada", "POST", `/studio/v1/threads/${earlier.gateThread}/state`, {
      asNode: "input",
    });
    expect(edit.status).toBe(201);
    const id = await newest();
    const paused = await call("bo", "POST", `/studio/v1/runs/${id}/continue`, {});
    expect(paused.json.status).toBe("waiting");
    const run = await call("bo", "POST", `/studio/v1/runs/${id}/resume`, {
      checkpointId: paused.json.lastCheckpointId,
      approval: { nodeId: "ask", approved: true },
    });
    expect(said(run)).toMatchObject({ userId: "ada", signedIn: { kind: "user", id: "ada" } });
  });

  it("goes on in a copy of its thread for the one who copied it", async () => {
    for (const [who, userId, whom] of [
      ["ada", "bo", { userId: "ada", signedIn: { kind: "user", id: "ada" } }],
      ["ada", undefined, { userId: null, signedIn: { kind: "user", id: "ada" } }],
      ["shop", "bo", { userId: "bo", signedIn: { kind: "user", id: "shop" } }],
    ] as const) {
      const open = await call("bo", "POST", "/studio/v1/threads", { entryId: "gate" });
      await call("bo", "POST", `/studio/v1/threads/${open.json.id}/runs`, {
        input: "hello",
        userId,
      });
      const copy = await call(who, "POST", `/studio/v1/threads/${open.json.id}/copy`, {});
      expect(copy.status).toBe(201);
      const [last] = (await call(who, "GET", `/studio/v1/threads/${copy.json.id}`)).json.runs;
      const { json } = await call(who, "GET", `/studio/v1/runs/${last.id}`);
      const run = await call(who, "POST", `/studio/v1/runs/${last.id}/resume`, {
        checkpointId: json.lastCheckpointId,
        approval: { nodeId: "ask", approved: true },
      });
      expect(said(run)).toMatchObject({ ...whom, sessionId: copy.json.id });
    }
  });

  it("keeps a session's name from a thread of somebody else", async () => {
    const start = { entry: "desk", input: "hello", sessionId: "wednesday" };
    expect(said(await call("shop", "POST", "/studio/v1/runs", start)).sessionId).toBe("wednesday");
    const make = (who: string, threadId: string) =>
      call(who, "POST", "/studio/v1/threads", { entryId: "desk", threadId });
    const taken = await make("ada", "wednesday");
    expect(taken).toMatchObject({ status: 409, json: { error: { code: "thread_exists" } } });
    const byRun = { input: "hello", entry: "desk", ifNotExists: "create" };
    expect((await call("ada", "POST", "/studio/v1/threads/wednesday/runs", byRun)).status).toBe(
      409,
    );
    expect((await make("ada", "thursday")).status).toBe(201);
    expect((await make("shop", "wednesday")).status).toBe(201);
  });

  it("does not start from a stored run in a workspace that the sign-in does not name", async () => {
    const before = await runs();
    const refused = await call("ada", "POST", `/studio/v1/runs/${earlier.workspace}/rerun`, {});
    expect(refused).toMatchObject({
      status: 403,
      json: { error: { details: { field: "workspaceId" } } },
    });
    expect(await runs()).toBe(before);
  });

  it("stays for whom the stored run is where the project lets the caller act for users", async () => {
    const [first] = (await call("shop", "GET", `/studio/v1/runs/${earlier.named}`)).json
      .checkpoints;
    const whom = { userId: "bo", signedIn: { kind: "user", id: "shop" } };
    const rerun = await call("shop", "POST", `/studio/v1/runs/${earlier.named}/rerun`, {});
    expect(said(rerun)).toMatchObject(whom);
    const from = { checkpointId: first.id };
    const fork = await call("shop", "POST", `/studio/v1/runs/${earlier.named}/fork`, from);
    expect(said(fork)).toMatchObject({ userId: "bo" });
    expect((await call("shop", "GET", `/studio/v1/runs/${earlier.named}/memory`)).status).toBe(200);
  });

  it("goes on for whom it was started when somebody else decides", async () => {
    const { json } = await call("ada", "GET", `/studio/v1/runs/${earlier.waiting}`);
    const run = await call("ada", "POST", `/studio/v1/runs/${earlier.waiting}/resume`, {
      checkpointId: json.lastCheckpointId,
      approval: { nodeId: "ask", approved: true },
    });
    expect(run.json.status).toBe("succeeded");
    expect(said(run)).toMatchObject({ userId: "bo", signedIn: null });
  });

  it("cannot be told who signed in by the answer that lets it go on", async () => {
    const started = await call("bo", "POST", "/studio/v1/runs", {
      entry: "gate",
      input: "hello",
      userId: "bo",
    });
    const resume = (metadata: unknown) =>
      call("bo", "POST", `/studio/v1/runs/${started.json.id}/resume`, {
        checkpointId: started.json.lastCheckpointId,
        approval: { nodeId: "ask", approved: true },
        metadata,
      });
    expect((await resume({ "omega:caller": { kind: "user", id: "ada" } })).status).toBe(409);
    expect(said(await resume({ more: "said" }))).toMatchObject({
      userId: "bo",
      signedIn: { kind: "user", id: "bo" },
    });
    // Nor for a run that nobody signed in to start, which carries no word about it yet.
    const { json } = await call("ada", "GET", `/studio/v1/runs/${earlier.unsigned}`);
    const goOn = (metadata: object) =>
      call("ada", "POST", `/studio/v1/runs/${earlier.unsigned}/resume`, {
        checkpointId: json.lastCheckpointId,
        approval: { nodeId: "ask", approved: true },
        metadata,
      });
    const refused = await goOn({ "omega:caller": { kind: "user", id: "ada" } });
    expect(refused.status).toBe(409);
    expect(refused.json.error.message).toContain("omega:caller");
    expect(said(await goOn({ more: "said" }))).toMatchObject({ signedIn: null });
  });
});

describe("the right to act for users", () => {
  type Said = boolean | undefined;
  /** What the front tells Studio of the caller after these decisions on one request. */
  const tells = (
    ...decisions: ReadonlyArray<readonly [operationId: string, actsForUsers: Said]>
  ): Said => {
    const principal = { kind: "user", id: "ada" } as const;
    for (const [operationId, actsForUsers] of decisions) {
      const decision = {
        allow: true,
        ...(actsForUsers !== undefined && { actsForUsers }),
      } as const;
      noteRunCallerDecision(principal, operationId, decision);
    }
    return mayActForUsers(principal);
  };

  it("needs every decision that starts a run for somebody, and one that says no is enough", () => {
    expect(tells()).toBeUndefined();
    expect(tells(["createRun", true])).toBe(true);
    expect(tells(["createRun", true], ["createThreadRun", undefined])).toBeUndefined();
    expect(tells(["createRun", undefined], ["createThreadRun", true])).toBeUndefined();
    expect(tells(["createRun", true], ["createThreadRun", false])).toBe(false);
    expect(tells(["createRun", false], ["createThreadRun", undefined], ["copyThread", true])).toBe(
      false,
    );
    expect(tells(["createRun", true], ["listRuns", false])).toBe(true);
    expect(tells(["listRuns", true])).toBeUndefined();
  });
});

describe("a run that the deployment's token starts", () => {
  it("is for whom the request names, and no request says who signed in", async () => {
    const server = await serve(dir, false);
    try {
      const body = {
        entry: "desk",
        input: "hello",
        userId: "bo",
        workspaceId: "south",
        sessionId: "tuesday",
      };
      const metadata = { "omega:caller": { kind: "user", id: "ada" } };
      const header = { "x-omega-run-caller": "of-the-client" };
      const run = await callsTo(server)(
        TOKEN,
        "POST",
        "/studio/v1/runs",
        { ...body, metadata },
        header,
      );
      expect(said(run)).toMatchObject({
        userId: "bo",
        workspaceId: "south",
        sessionId: "tuesday",
        signedIn: null,
      });
    } finally {
      await server.close();
    }
  }, 60_000);
});
