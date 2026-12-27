// `/forget` and the model's forget tool take the summaries that a dream made of the forgotten fact, say so, and an undo leaves them out.
import { DreamingEngine, InMemoryMemoryStore } from "@omega/core";
import { describe, expect, it } from "vitest";
import { summariesFirst, summariesMadeOf } from "../dream-summaries.js";
import {
  forgetUserFactsReport,
  planForgetTargets,
  rememberVerifiedUserFact,
  restoreForgottenRecords,
} from "./memory-operator.js";
import { createForgottenRecords } from "./forgotten-records.js";
import { createChatMemoryTools } from "./memory-tools.js";
import { forgetCardLines } from "./status-tool-card-summary.js";
import { createMemoryTransparencySlashCommand } from "./memory-transparency-surface.js";

const WORD = "zebrafinch-8822";
const FACT = `the door code of the harbor office is ${WORD}`;
const scope = (sessionId: string) => ({ projectId: "ws", sessionId, agentId: "omega-chat" });

/** Three facts of three chats and the lesson that a dream made of them, which quotes each; returns the id of that lesson. */
async function dreamt() {
  const store = new InMemoryMemoryStore();
  for (const [index, fact] of [
    FACT,
    "the harbor office opens at nine",
    "the harbor office has a blue boat",
  ].entries())
    expect((await rememberVerifiedUserFact(store, fact, scope(`s${index}`), "user")).ok).toBe(true);
  await new DreamingEngine({ store }).runDreamCycle();
  const made = (await store.list()).filter(
    (record) => record.metadata?.["dreamId"] !== undefined && record.content.includes(WORD),
  );
  expect(made.length).toBeGreaterThan(0);
  return { store, made: made.map((record) => record.id) };
}

const contents = async (store: InMemoryMemoryStore) =>
  (await store.list()).map((record) => record.content);

describe("/forget and the summaries of dreams", () => {
  it("previews them, erases them with the fact, and all is verified", async () => {
    const { store, made } = await dreamt();
    const again = await store.put({
      scope: "workspace",
      workspaceId: "ws",
      kind: "semantic",
      content: "A summary of a summary",
      tags: [],
      importance: 0.5,
      metadata: { dreamId: "dream_2", consolidatedFrom: [made[0]!] },
    });
    const plan = await planForgetTargets(store, WORD, scope("s9"));
    expect(plan.derived.map((record) => record.id).sort()).toEqual([...made, again.id].sort());
    const report = await forgetUserFactsReport(store, WORD, scope("s9"));
    expect(report.erased.map((item) => item.content)).toEqual(
      plan.all.map((record) => record.content),
    );
    expect(report.erased.every((item) => item.verified)).toBe(true);
    expect([
      report.failed,
      report.summariesErased,
      report.snapshots?.map((record) => record.content),
    ]).toEqual([[], made.length + 1, [FACT]]);
    expect(await contents(store)).toHaveLength(2);
    expect(JSON.stringify([await store.list(), await store.listOperations()])).not.toContain(WORD);
  });

  it("says in one line that an undo does not bring them back, and it does not", async () => {
    const { store, made } = await dreamt();
    let text = "";
    const command = createMemoryTransparencySlashCommand({
      io: { stdout: { write: (part: string) => ((text += part), true) } },
      ...{ json: false, memory: store, ...scope("s9") },
    });
    await command.run(`/forget ${WORD} --yes`, undefined as never);
    expect(text).toContain("/forget undo does not bring");
    expect(text).not.toMatch(/unverified|not verified/i);
    text = "";
    await command.run("/forget undo", undefined as never);
    expect(text).toContain("Restored 1 forgotten fact");
    const now = await store.list();
    expect(now.map((record) => record.content)).toContain(FACT);
    expect(
      now.filter(
        (record) =>
          made.includes(record.id) ||
          (record.metadata?.["dreamId"] !== undefined && record.content.includes(WORD)),
      ),
    ).toEqual([]);
  });

  it("says nothing of them when none was made", async () => {
    const store = new InMemoryMemoryStore();
    await rememberVerifiedUserFact(store, FACT, scope("s0"), "user");
    const report = await forgetUserFactsReport(store, WORD, scope("s9"));
    expect(["summariesErased" in report, report.snapshots?.length]).toEqual([false, 1]);
    expect(
      (await restoreForgottenRecords(store, report.snapshots ?? [], scope("s9"))).failed,
    ).toEqual([]);
  });

  it("the model's tool says verified absent, also when it names the fact before its summary", async () => {
    const { store } = await dreamt();
    const forget = createChatMemoryTools({
      memory: store,
      workspaceId: "ws",
      agentId: "omega-chat",
    }).find((tool) => tool.name === "forget")!;
    const out = (await forget.execute({ query: FACT }, {} as never)) as { readonly note: string };
    expect(out.note).toMatch(/^erased \+ verified absent\b/);
    expect((await contents(store)).join()).not.toContain(WORD);
  });

  it("the model's tool erases a named summary before its fact, and an undo brings back the fact alone", async () => {
    const { store, made } = await dreamt();
    const erasedIds: string[] = [];
    const erase = store.delete.bind(store);
    store.delete = async (...given) => {
      erasedIds.push(given[0]);
      return await erase(...given);
    };
    const forgottenRecords = createForgottenRecords();
    const tools = createChatMemoryTools({
      memory: store,
      workspaceId: "ws",
      agentId: "omega-chat",
      onForgotten: forgottenRecords.keep,
    });
    const call = async (name: string, input: object): Promise<Record<string, unknown>> =>
      (await tools
        .find((tool) => tool.name === name)!
        .execute(input as never, { runId: "run-1" } as never)) as never;
    await call("recall", { query: "door code of the harbor office" });
    const fact = (await store.list()).find((record) => record.content === FACT)!.id;
    const out = await call("forget", { ids: [fact, ...made] });
    expect(erasedIds).toEqual([...made, fact]);
    expect(out).toMatchObject({ ok: true, undo: "/forget undo", summariesErased: made.length });
    expect(out["note"]).toContain("/forget undo does not bring back a summary");
    expect(forgetCardLines(out as never).join()).toContain(
      "/forget undo does not bring back a summary",
    );
    let text = "";
    const command = createMemoryTransparencySlashCommand({
      io: { stdout: { write: (part: string) => ((text += part), true) } },
      ...{ json: false, memory: store, forgottenRecords, ...scope("s9") },
    });
    await command.run("/forget undo", undefined as never);
    expect(text).toContain("Restored 1 forgotten fact");
    const now = (await store.list()).filter((record) => record.content.includes(WORD));
    expect(now.map((record) => record.content)).toEqual([FACT]);
  });

  it("the model's tool offers no undo when only a summary went", async () => {
    const { store, made } = await dreamt();
    const kept: string[] = [];
    const tools = createChatMemoryTools({
      ...{ memory: store, workspaceId: "ws", agentId: "omega-chat" },
      onForgotten: (records) => kept.push(...records.map((record) => record.id)),
    });
    const call = async (name: string, input: object): Promise<Record<string, unknown>> =>
      (await tools
        .find((tool) => tool.name === name)!
        .execute(input as never, { runId: "run-1" } as never)) as never;
    await call("recall", { query: "door code of the harbor office" });
    const out = await call("forget", { ids: made });
    expect(out).toMatchObject({ ok: true, summariesErased: made.length });
    expect([out["undo"], kept]).toEqual([undefined, []]);
    expect(out["note"]).not.toContain("/forget undo");
  });

  it("orders records whose summaries name each other, and each once", () => {
    const record = (id: string, of: readonly string[]) =>
      ({ id, metadata: of.length > 0 ? { dreamId: "d", consolidatedFrom: of } : {} }) as never;
    const records = [
      record("fact", []),
      record("top", ["low"]),
      record("low", ["fact"]),
      record("x", ["y"]),
      record("y", ["x"]),
    ];
    const ordered = summariesFirst(records).map(({ id }) => id);
    expect(ordered.slice().sort()).toEqual(["fact", "low", "top", "x", "y"]);
    expect([ordered.indexOf("top") < ordered.indexOf("low"), ordered.at(-1)]).toEqual([
      true,
      "fact",
    ]);
    const chain = Array.from({ length: 30_000 }, (_, at) => record(`s${at}`, [`s${at + 1}`]));
    expect(summariesFirst([...chain].reverse())).toEqual(chain);
    expect(summariesMadeOf(chain, new Set(["s30000"]))).toHaveLength(30_000);
  });
});
