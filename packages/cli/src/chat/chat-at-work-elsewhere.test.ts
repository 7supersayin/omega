/** Two windows with one chat: what the second one knows of the work in the first one, and what it tells the person and the model. */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Message } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatAtWorkElsewhere,
  type LiveSessionEntry,
  listLiveSessions,
  liveSessionListing,
  liveSessionsDir,
  registerLiveSession,
  sessionOpenElsewhereNote,
  workElsewhereText,
} from "./live-sessions.js";
import { resumedTranscriptMessages } from "./transcript-turns.js";
import { cardsOfRunningTurn } from "./tui/tool-output-artifacts.js";
import {
  createTuiTurnQueue,
  createTuiTurnQueuePersistence,
  TUI_TURN_QUEUE_PERSISTENCE_PROTOCOL,
} from "./tui/turn-queue.js";
import type { TuiMessage } from "./tui/types.js";
import { endedTurnRow } from "./turn-checkpoint.js";
import {
  CUT_OFF,
  historyWithTurnWork,
  ROOM_TO_GO_ON,
  STILL_AT_WORK,
  turnWorkOf,
  withTurnWork,
} from "./turn-work.js";
import { TURN_LOST } from "./turn-work-done.js";

let home: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-elsewhere-"));
  env = { OMEGA_HOME: home, HOME: home };
  vi.stubEnv("OMEGA_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

/** Another window of this person. The process that runs the tests stands in for it. */
function window(change: { [K in keyof LiveSessionEntry]?: LiveSessionEntry[K] | undefined }): void {
  mkdirSync(liveSessionsDir(env), { recursive: true });
  const entry = {
    protocol: "omega-live-session/v1",
    pid: process.ppid,
    sessionId: "shared",
    workspace: home,
    surface: "fullscreen",
    startedAt: "",
    updatedAt: "",
    state: "working",
    mergesSaves: true,
    ...change,
  };
  writeFileSync(path.join(liveSessionsDir(env), `${process.ppid}.json`), JSON.stringify(entry), {
    mode: 0o600,
  });
}
const at = (time: string): string => new Date(`2026-12-26T${time}:00`).toISOString();
const NOW = new Date("2026-12-26T21:00:00");

describe("a chat that is at work in another window", () => {
  it("is known with how long it takes already, in whole minutes", () => {
    expect(chatAtWorkElsewhere("shared", env, NOW)).toBeUndefined();
    window({ workingSince: at("19:31") });
    expect(chatAtWorkElsewhere("shared", env, NOW)).toEqual({ lasts: "1h 29m" });
    expect(chatAtWorkElsewhere("another", env, NOW)).toBeUndefined();
    expect(chatAtWorkElsewhere("shared", env, new Date("2026-12-27T20:40:00"))).toEqual({
      lasts: "1d 01h",
    });
    window({ workingSince: at("20:57") });
    expect(chatAtWorkElsewhere("shared", env, NOW)).toEqual({ lasts: "3m" });
    for (const justNow of ["21:00", "21:05"]) {
      window({ workingSince: at(justNow) });
      expect(chatAtWorkElsewhere("shared", env, NOW)).toEqual({});
    }
    window({ state: "waiting-approval", workingSince: at("08:05") });
    expect(chatAtWorkElsewhere("shared", env, NOW)).toEqual({ lasts: "12h 55m", waits: true });
    window({}); // an older version does not say since when
    expect(chatAtWorkElsewhere("shared", env, NOW)).toEqual({});
    window({ state: "idle" });
    expect(chatAtWorkElsewhere("shared", env, NOW)).toBeUndefined();
  });

  it("is said with the time it takes already", () => {
    expect(workElsewhereText({ lasts: "3m" })).toBe(
      "This chat has been at work in another window for 3m. It goes on there, and is not started a second time here.",
    );
  });

  it("is said in the note, unless a row says it, and an older version is named first", () => {
    window({});
    expect(sessionOpenElsewhereNote("shared", env)).toBe(
      "This chat is at work in another window. It goes on there, and is not started a second time here.",
    );
    expect(sessionOpenElsewhereNote("shared", env, true)).toBeUndefined();
    window({ state: "waiting-approval" });
    expect(sessionOpenElsewhereNote("shared", env)).toBe(
      "This chat is waiting for your answer in another window. Answer there, then the work goes on. Nothing is started a second time here.",
    );
    window({ mergesSaves: undefined });
    expect(sessionOpenElsewhereNote("shared", env, true)).toContain("An older version of Omega");
    window({ state: "idle" });
    expect(sessionOpenElsewhereNote("shared", env, true)).toContain("also open in another window");
  });

  it("notes itself when it began, through a question and a change of the cost, and lists nothing new", () => {
    let time = 0;
    const live = registerLiveSession({
      sessionId: "own",
      workspace: home,
      surface: "line",
      env,
      now: () => new Date(Date.UTC(2026, 11, 26, 10, (time += 1))),
    });
    const own = (): LiveSessionEntry => listLiveSessions({ env })[0]!;
    live.update({ costUsd: 1 });
    expect(own().workingSince).toBeUndefined();
    live.update({ state: "working" });
    const since = own().workingSince;
    expect(since).toMatch(/^2026-12-26T10:/u);
    live.approval(1);
    live.approval(-1);
    live.update({ costUsd: 2 });
    expect(own()).toMatchObject({ state: "working", workingSince: since });
    expect(liveSessionListing(own())).not.toHaveProperty("workingSince");
    live.update({ state: "idle" });
    expect(own().workingSince).toBeUndefined();
    live.update({ state: "working" });
    expect(own().workingSince).not.toBe(since);
    live.close();
  });
});

describe("its message without an answer yet", () => {
  const call = { id: "c1", name: "shell", arguments: { command: "npm run deploy" } };
  const row = endedTurnRow(TURN_LOST, { calls: [call], results: [] })!;
  const chat: Message[] = [{ role: "user", content: "deploy the shop" }, row];

  it("does not stand there as ended, and offers no /continue", () => {
    const line = (isAtWork: boolean) => resumedTranscriptMessages(chat, isAtWork).at(-1)!.text;
    expect(line(false)).toBe(
      "The chat ended here after 1 step, before the answer. /continue goes on.",
    );
    expect(line(true)).toBe("Another window works on this, 1 step so far.");
  });

  it("shows each step as its file has it, and the cards of earlier messages as they were", () => {
    const digest = (id: string): string =>
      createHash("sha256").update(id).digest("hex").slice(0, 8);
    const card = (id: string): TuiMessage => ({
      id: `tool-output-${id}-${digest(id)}-01234567-89ab-4cde-8f01-23456789abcd`,
      role: "tool",
      text: id,
    });
    const step = (id: string, content: unknown) => [
      { role: "assistant", content: "", toolCalls: [{ ...call, id }] },
      { role: "tool", toolCallId: id, content: JSON.stringify(content) },
    ];
    const steps = [
      ...step("c1", { exitCode: 0, stdout: "part 1\n", stderr: "" }),
      ...step("c2", { ok: false, error: "no such file" }),
      { role: "assistant", content: "", toolCalls: [{ ...call, id: "c3" }] },
      { role: "tool", toolCallId: "c3", content: CUT_OFF },
    ] as unknown as Message[];
    const cards = cardsOfRunningTurn(steps, [card("c0"), card("c1")]);
    expect(cards.map(({ text, tool }) => [text, tool?.state, tool?.output])).toEqual([
      ["c0", undefined, undefined],
      ["npm run deploy", "ok", "part 1"],
      ["npm run deploy", "failed", "no such file"],
      ["npm run deploy", "running", undefined],
    ]);
  });

  it("is not the model's to go on with, until the other window has stopped", () => {
    const work = turnWorkOf(row)!;
    const from = { recordId: "r", sessionId: "shared", work };
    const read = [chat[0]!, withTurnWork(row, { ...work, fromFiles: from } as never)];
    const told = (): string =>
      historyWithTurnWork(read, ROOM_TO_GO_ON, () => true)
        .map(({ content }) => String(content))
        .join("\n");
    window({});
    expect(told()).toContain(STILL_AT_WORK);
    window({ state: "idle" });
    expect(told()).not.toContain(STILL_AT_WORK);
  });
});

it("what waits in the other window is left to it, and taken over once that one is closed", async () => {
  const records = new Map<string, readonly string[]>([["b", ["what waits there"]]]);
  let live = "a";
  const queue = createTuiTurnQueue();
  const persistence = createTuiTurnQueuePersistence<object>(queue, {
    liveRecordId: () => live,
    save: async (_store, id, state) => {
      records.set(
        id,
        state.items.map(({ input }) => input),
      );
    },
  });
  const item = { id: 1, input: "what waits there" };
  const saved = { protocol: TUI_TURN_QUEUE_PERSISTENCE_PROTOCOL, items: [item] };
  queue.add("own");
  persistence.begin({}, "a", undefined);
  queue.clear();
  live = "b";
  expect(persistence.switchTo(undefined)).toBe(0);
  await persistence.written();
  expect(records.get("b")).toEqual(["what waits there"]); // not written over by this window
  expect(persistence.takeOver(saved)).toBe(1);
  expect(queue.persistedState({ heldOnly: true }).items.map(({ input }) => input)).toEqual([
    "what waits there",
  ]);
});
