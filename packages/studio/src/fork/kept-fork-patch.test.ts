// A fork's edits keep a hidden value with its own entry, whichever way they are written: a whole list with the word in it, or place by
// place without it. The routes that a person and a program use are the real ones.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type AgentWorkflow,
  createOmega,
  defineWorkflow,
  InMemoryTraceSink,
  inputStep,
  outputStep,
  workflowEdge,
} from "@omega/core";
import { StudioClient, type StudioForkPatchOperation } from "@omega/studio-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { StudioSecretValues } from "../http/redaction.js";
import type { StudioProject, StudioProjectEntry } from "../project/types.js";
import { startStudioServer } from "../server.js";
import { StudioDevStore } from "../store/dev-store.js";
import { forkPatchWithKeptHidden } from "./kept-fork-patch.js";

const HIDDEN = "[redacted]";
const secret = (name: string) => `${name}-9e2b-for-tests`;
const cred = (name: string) => ({ name, key: secret(name) });
const shown = (name: string) => ({ name, key: HIDDEN });
const secrets = new StudioSecretValues(["mail", "pay", "map"].map(secret));
const at = { nodes: { start: { creds: [cred("mail"), cred("pay"), cred("map")], note: "plain" } } };
const kept = (operations: Omit<StudioForkPatchOperation, "nodeId">[], held: object = at) => {
  const patch = operations.map((operation) => ({ nodeId: "start", ...operation }));
  try {
    const answer = forkPatchWithKeptHidden(patch, held as never, () => undefined, secrets);
    return (answer as StudioForkPatchOperation[]).map(({ nodeId: _node, ...rest }) => rest);
  } catch (error) {
    return (error as Error).message;
  }
};
const mixed = (place: string, name: string) =>
  `Entry "${name}": start.${place} would keep its hidden value while other entries of its list change too, so it may belong to another one. Change one entry at a time, or type the values.`;
const unclear = (place: string, name: string) =>
  `Entry "${name}": start.${place} holds [redacted], and it is not clear which value it stands for. Type the value to use.`;
const replace = (place: string, value: unknown) => ({
  op: "replace" as const,
  path: `/creds${place}`,
  value: value as never,
});

describe("a fork's edits beside a hidden value", () => {
  it("put it back while every entry with one comes back, or say that it is not clear", () => {
    const [mail, pay, map] = ["mail", "pay", "map"].map(shown);
    expect(kept([replace("", [map, "new", mail, pay])])).toEqual([
      replace("", [cred("map"), "new", cred("mail"), cred("pay")]),
    ]);
    const whole = { creds: [map, pay, mail], note: "changed" };
    expect(kept([{ op: "replace", path: "", value: whole }])).toEqual([
      { op: "replace", path: "", value: { ...whole, creds: ["map", "pay", "mail"].map(cred) } },
    ]);
    for (const list of [
      [pay, map],
      [{ ...mail, on: true }, pay, map],
      [mail, mail, pay, map],
      [{ name: "mail", key: "typed" }, pay, map],
    ])
      expect(kept([replace("", list)])).toMatch(
        /^Entry "\w+": start\.creds\.[01]\.key holds \[redacted\], and/u,
      );
    expect(kept([replace("", [mail, pay, map, shown("sms")])])).toBe(unclear("creds.3.key", "sms"));
    expect(kept([{ op: "add", path: "/creds/0", value: mail }])).toBe(
      'Entry "mail": start.creds.0.key holds [redacted], which stands for a hidden value. Type the value to use, or take it out.',
    );
    expect(kept([{ op: "replace", path: "/note", value: HIDDEN }])).toBe(
      "start.note holds [redacted], which stands for a hidden value. Type the value to use, or take it out.",
    );
  });

  it("place by place are taken at their word for one entry, and refused where two lists may have been compared", () => {
    const gone = { op: "remove" as const, path: "/creds/2" };
    for (const [operations, place, name] of [
      // The first one taken out, the same with a new name for the next one, two that change places, two new names.
      [[replace("/0/name", "pay"), replace("/1/name", "map"), gone], "creds.0", "pay"],
      [[replace("/0/name", "payments"), replace("/1/name", "map"), gone], "creds.0", "payments"],
      [[replace("/1/name", "map"), gone], "creds.1", "map"],
      [[replace("/0/name", "pay"), replace("/1/name", "mail")], "creds.0", "pay"],
    ] as const)
      expect(kept([...operations])).toBe(mixed(place, name));
    for (const operations of [
      [replace("/1/name", "payments")],
      [{ op: "add" as const, path: "/creds/0/on", value: true }],
      [replace("/0/key", "a new one"), replace("/1/key", "a new one")],
      [{ op: "remove" as const, path: "/creds/0" }],
      [
        { op: "remove" as const, path: "/creds/0" },
        { op: "remove" as const, path: "/creds/0" },
      ],
      [{ op: "add" as const, path: "/creds/-", value: { name: "sms", key: "a new one" } }],
      [{ op: "add" as const, path: "/creds/0", value: { name: "sms", key: "a new one" } }],
    ])
      expect(kept(operations)).toEqual(operations);
  });

  it("take no entry, and no part of one, that reads like another one of the list", () => {
    const typed = "holds [redacted], which stands for a hidden value. Type the value to use";
    expect(kept([replace("/0", shown("pay"))])).toContain(`start.creds.0.key ${typed}`);
    const post = { ...shown("post"), on: true };
    expect(kept([replace("/0", post)])).toEqual([replace("/0", { ...post, key: secret("mail") })]);
    expect(kept([replace("/0", shown("mail"))])).toEqual([replace("/0", cred("mail"))]);
    expect(kept([replace("/0", { ...shown("pay"), on: true })])).toContain(
      `start.creds.0.key ${typed}`,
    );
    // Several that come whole each say whose value they keep; one that comes in parts beside them does not.
    const bank = { op: "replace" as const, path: "/creds/1", value: shown("bank") };
    expect(kept([replace("/0", post), bank])).toEqual([
      replace("/0", { ...post, key: secret("mail") }),
      replace("/1", { ...bank.value, key: secret("pay") }),
    ]);
    expect(kept([replace("/0", post), replace("/1/name", "bank")])).toBe(mixed("creds.1", "bank"));
    expect(kept([replace("/0", post), replace("/0/name", "map"), bank])).toBe(
      mixed("creds.0", "map"),
    );
    // One is gone, and the new name can belong to either: it is asked for. More that is the same says which one it is.
    const out = { op: "remove" as const, path: "/creds/2" };
    expect(kept([replace("/0", shown("w345")), replace("/1", shown("map")), out])).toContain(
      'Entry "map": start.creds.1.key holds [redacted]',
    );
    expect(kept([replace("/0", shown("w345")), replace("/1", shown("bank")), out])).toBe(
      mixed("creds.0", "w345"),
    );
    expect(
      kept([replace("/0", { ...shown("mail"), on: true }), { op: "remove", path: "/creds/1" }]),
    ).toEqual([replace("/0", { ...cred("mail"), on: true }), { op: "remove", path: "/creds/1" }]);
    const doors = ["mail", "pay"].map((user) => ({
      auth: { user, header: `Bearer ${secret(user)}` },
    }));
    const auth = (user: string) => replace("/0/auth", { user, header: `Bearer ${HIDDEN}` });
    const held = { nodes: { start: { creds: doors } } };
    expect(kept([auth("pay")], held)).toContain(`start.creds.0.auth.header ${typed}`);
    expect(kept([auth("mail")], held)).toEqual([replace("/0/auth", doors[0]!.auth)]);
    // Nor what an entry showed that an operation before has taken out or changed.
    const first = { op: "remove" as const, path: "/creds/0" };
    expect(kept([first, replace("/0", shown("mail"))])).toContain(`start.creds.0.key ${typed}`);
    expect(kept([replace("/0/name", "x"), replace("/2", shown("mail"))])).toContain(
      `start.creds.2.key ${typed}`,
    );
    // A hidden value can be the name of a key too.
    const named = ["mail", "pay"].map((name) => ({ name, [secret(name)]: 1 }));
    const gone = [replace("/0/name", "pay"), { op: "remove" as const, path: "/creds/1" }];
    expect(kept(gone, { nodes: { start: { creds: named } } })).toBe(mixed("creds.0", "pay"));
  });

  it("tell nothing of a hidden name, however long it is", () => {
    const long = `long-${"a1B2c3D4e5".repeat(8)}-for-tests`;
    const all = new StudioSecretValues([long, secret("mail")]);
    for (const field of ["name", "id", "label", "title"]) {
      const held = {
        nodes: {
          start: {
            creds: [
              { [field]: long, note: "a", key: secret("mail") },
              { [field]: "b", note: "b", key: secret("mail") },
            ],
          },
        },
      };
      for (const patch of [
        [{ nodeId: "start", ...replace("/0/note", HIDDEN) }],
        [
          { nodeId: "start", ...replace("/0/note", "x") },
          { nodeId: "start", ...replace("/1/note", "y") },
        ],
      ]) {
        let words = "";
        try {
          forkPatchWithKeptHidden(patch, held, () => undefined, all);
        } catch (error) {
          words = (error as Error).message;
        }
        expect(words).toMatch(/^start\.creds\.0/u);
        expect(words).not.toContain(long.slice(0, 8));
      }
    }
  });

  it("are left alone where nothing is hidden, and take no word where Studio cannot look", () => {
    const note = [{ op: "replace" as const, path: "/note", value: `my ${HIDDEN}` }];
    expect(kept(note, { nodes: { start: { note: "plain" } } })).toEqual(note);
    expect(kept(note, undefined as never)).toContain("start.note holds [redacted]");
    const python = { values: { creds: [cred("mail"), cred("pay")] } };
    const state = [{ channel: "creds", update: [shown("pay"), shown("mail")] }];
    const back = { state: [{ channel: "creds", update: [cred("pay"), cred("mail")] }] };
    expect(forkPatchWithKeptHidden({ state }, python, undefined, secrets)).toEqual(back);
    const one = [{ channel: "creds", update: [shown("pay")] }];
    expect(() => forkPatchWithKeptHidden({ state: one }, python, undefined, secrets)).toThrow(
      "creds.0.key holds [redacted], and it is not clear which value it stands for.",
    );
    const declared = { state: python.values };
    const reducer = (name: string) => () => name;
    expect(forkPatchWithKeptHidden({ state }, declared, reducer("last"), secrets)).toEqual(back);
    expect(() => forkPatchWithKeptHidden({ state }, declared, reducer("append"), secrets)).toThrow(
      "creds.0.key holds [redacted]",
    );
  });

  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  it("over the routes: the new run gets the value of its own entry, and a preview says what is not clear", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-studio-kept-fork-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const definition = defineWorkflow({
      id: "keys",
      name: "Keys",
      steps: [inputStep("start"), outputStep("out")],
      edges: [workflowEdge("start", "out")],
    });
    const workflow: AgentWorkflow = definition.workflow;
    const entry: StudioProjectEntry = {
      id: "keys",
      kind: "workflow",
      label: "Keys",
      source: { module: "./keys.ts", export: "workflow" },
      body: {
        workflow,
        agents: [],
        tools: [],
        fixture: {
          workflow,
          app: createOmega({ trace: new InMemoryTraceSink() }) as never,
          definition: definition as never,
        },
      },
    };
    const devStore = await StudioDevStore.open({ location: path.join(root, "studio.sqlite") });
    const project: StudioProject = {
      name: "keys",
      root,
      source: "manifest",
      secretValues: ["mail", "pay"].map(secret),
      entries: [entry],
    };
    const server = await startStudioServer({ project, devStore });
    cleanups.push(async () => {
      await server.close();
      devStore.close();
    });
    const client = new StudioClient({ baseUrl: server.url, token: server.token });
    const thread = await client.createThread({ entryId: "keys" });
    const parent = await client.runOnThread(thread.id, {
      input: { creds: [cred("mail"), cred("pay")] },
    });
    const { id: checkpointId, state } = parent.checkpoints[0]!;
    const output = (state.nodes as { start: { creds: object[] } }).start;
    expect(output.creds).toEqual([shown("mail"), shown("pay")]);
    const patch = (creds: object[]) => ({
      checkpointId,
      patch: [{ nodeId: "start", op: "replace" as const, path: "/creds", value: creds as never }],
    });
    await expect(client.previewFork(parent.id, patch([output.creds[1]!]))).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining("it is not clear which value it stands for"),
    });
    const { run } = await client.fork(parent.id, patch([output.creds[1]!, output.creds[0]!]));
    expect(run.output).toEqual({ creds: [shown("pay"), shown("mail")] });
    const stored = JSON.stringify(await devStore.runs.get(run.id));
    expect(stored).toContain(JSON.stringify({ creds: [cred("pay"), cred("mail")] }));
    expect(stored).not.toContain(HIDDEN);
  }, 30_000);
});
