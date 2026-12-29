import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { liveSessionsDir, registerLiveSession } from "./live-sessions.js";
import {
  claimWaitingWork,
  closedWaitingWork,
  forgetWaitingWork,
  noteWaitingWork,
} from "./waiting-work.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-waiting-work-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const HOUR = 3_600_000;
const PLAN = { vendor: "anthropic", isOnPlan: true };
const NOW = Date.UTC(2026, 5, 15, 12);
const closed = (now = NOW, open: readonly string[] = []) =>
  closedWaitingWork(root, {}, now, () => open);

describe("work that waits for a used-up plan", () => {
  it("is found at the next start, until it is forgotten", () => {
    expect(closed()).toBeUndefined();
    const work = { sessionId: "chat-1", since: NOW - HOUR, until: NOW + HOUR, ...PLAN };
    noteWaitingWork(root, work);
    expect(closed()).toMatchObject(work);
    expect(closed(NOW + 5 * HOUR)).toMatchObject(work);
    forgetWaitingWork(root, "chat-1");
    forgetWaitingWork(root, "chat-1");
    expect(closed()).toBeUndefined();
  });

  it("is the one that was cut off last, and not that of a chat in another window", () => {
    for (const [sessionId, since] of [
      ["old", 3],
      ["newest", 1],
      ["middle", 2],
    ] as const)
      noteWaitingWork(root, { sessionId, since: NOW - since * HOUR, until: NOW, ...PLAN });
    expect(closed()?.sessionId).toBe("newest");
    expect(closed(NOW, ["newest"])?.sessionId).toBe("middle");
    expect(closed(NOW, ["newest", "middle", "old"])).toBeUndefined();
  });

  it("is dropped two weeks behind its time", () => {
    noteWaitingWork(root, { sessionId: "chat-1", since: NOW, until: NOW + HOUR, ...PLAN });
    expect(closed(NOW + HOUR + 15 * 24 * HOUR)).toBeUndefined();
    expect(readdirSync(path.join(root, "waiting-work"))).toEqual([]);
  });

  it("holds nothing but two times and who paid, and takes no name that leads out of its folder", () => {
    noteWaitingWork(root, {
      sessionId: "chat-1",
      since: NOW,
      until: NOW + HOUR,
      ...PLAN,
      said: "secret",
    } as never);
    expect(
      JSON.parse(readFileSync(path.join(root, "waiting-work", "chat-1.json"), "utf8")),
    ).toEqual({ since: NOW, until: NOW + HOUR, ...PLAN, noted: expect.any(String) });
    noteWaitingWork(root, { sessionId: "../out", since: NOW, until: NOW, ...PLAN });
    expect(readdirSync(root)).toEqual(["waiting-work"]);
  });

  it("passes over a file that is no note", () => {
    noteWaitingWork(root, { sessionId: "chat-1", since: NOW, until: NOW, ...PLAN });
    for (const text of ["", "null", "{}", '{"since":"now","until":1}']) {
      writeFileSync(path.join(root, "waiting-work", "chat-1.json"), text);
      expect(closed()).toBeUndefined();
    }
  });

  it("goes to one window alone, however many ask about it", () => {
    noteWaitingWork(root, { sessionId: "chat-1", since: NOW, until: NOW, ...PLAN });
    const [first, second] = [closed()!, closed()!];
    expect(claimWaitingWork(root, first)).toBe(true);
    expect(claimWaitingWork(root, second)).toBe(false);
    // The first one waits on with it, and has noted it anew: the second does not take that either.
    noteWaitingWork(root, first);
    expect(claimWaitingWork(root, second)).toBe(false);
    expect(closed()).toBeDefined();
  });

  it("is found after the computer was started again, when another program has the number of its window", () => {
    noteWaitingWork(root, { sessionId: "chat-1", since: NOW, until: NOW, ...PLAN });
    const env = { OMEGA_HOME: path.join(root, "home") };
    const window = registerLiveSession({
      sessionId: "chat-1",
      workspace: root,
      surface: "fullscreen",
      env,
    });
    try {
      expect(closedWaitingWork(root, env, NOW)).toBeUndefined(); // this very process has it open
      const file = path.join(liveSessionsDir(env), `${process.pid}.json`);
      const entry = JSON.parse(readFileSync(file, "utf8")) as object;
      writeFileSync(
        file,
        JSON.stringify({ ...entry, startedAt: new Date(NOW - 24 * 30 * HOUR).toISOString() }),
      );
      expect(closedWaitingWork(root, env, NOW)?.sessionId).toBe("chat-1");
    } finally {
      window.close();
    }
  });
});
