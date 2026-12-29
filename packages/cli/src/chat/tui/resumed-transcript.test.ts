import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Message } from "@omega/core";
import { COMPACT_SUMMARY_HEADER } from "../auto-compaction.js";
import { attachmentHistoryText } from "../image-input.js";
import { createImplementationProgressGuard } from "./turn-progress-guard.js";
import {
  compactionSummaryLabel,
  isRuntimeSteeringText,
  resumedConversationMessages,
  shortOnScreen,
} from "./resumed-transcript.js";

describe("resumed transcript repaint", () => {
  it("drops the controller's steering rows that were stored as user messages", () => {
    const history: Message[] = [
      { role: "system", content: "system prompt" },
      { role: "user", content: "the test fails. fix it" },
      { role: "user", content: "[tool convergence guard]\nStop re-reading calc.js." },
      { role: "user", content: "[implementation completion gate]\nThe first successful workspace mutation followed 7 results." },
      { role: "user", content: "[implementation progress guard: escalation]\nStop inspecting." },
      { role: "user", content: "[context budget guard]\nThe context window is 91% used." },
      { role: "user", content: "[browser dashboard scope guard]\nread the full table" },
      { role: "user", content: "[structured-row retrieval progress]\n3 rows covered" },
      { role: "tool", content: "{\"ok\":true}" },
      { role: "assistant", content: "Fixed add in calc.js." },
    ];
    expect(resumedConversationMessages(history).map((message) => `${message.role}:${message.text}`)).toEqual([
      "user:the test fails. fix it",
      "assistant:Fixed add in calc.js.",
    ]);
  });

  it("shows the names of the files that went along, and not the mark for the model", () => {
    const history: Message[] = [
      { role: "user", content: attachmentHistoryText("what is wrong", ["/a/error.png"]) },
      { role: "assistant", content: "The disk is full." },
    ];
    expect(resumedConversationMessages(history).map(({ text }) => text)).toEqual([
      "what is wrong\nerror.png",
      "The disk is full.",
    ]);
  });

  it("shows what a person typed while Omega worked, without the note that stood in front of it", () => {
    const history: Message[] = [
      { role: "user", content: "write the files" },
      {
        role: "user",
        content:
          "[steering] The user sent this WHILE you were working (a mid-turn steer, not a new unrelated request). It is a deliberate course-correction — re-evaluate your current approach against it, keep the work that is still right, and change course where the user is redirecting you.\n\nuse blue, not red",
      },
      { role: "assistant", content: "They are blue." },
    ];
    expect(resumedConversationMessages(history).map(({ role, text }) => `${role}:${text}`)).toEqual([
      "user:write the files",
      "user:use blue, not red",
      "assistant:They are blue.",
    ]);
  });

  it("recognizes every notice the real implementation progress guard writes", () => {
    const guard = createImplementationProgressGuard("fix the bug in calc.js so the failing test passes");
    const notices = [];
    for (let index = 0; index < 30; index += 1) notices.push(guard.observe({ name: "file_read", ok: true }));
    notices.push(guard.observe({ name: "edit_file", ok: true }));
    notices.push(guard.observe({ name: "terminal_exec", ok: true, detail: "npm test" }));
    const written = notices.filter((notice) => notice !== undefined);
    expect(written.map((notice) => notice.level)).toEqual(expect.arrayContaining(["nudge", "escalate", "completion", "verification"]));
    for (const notice of written) expect(isRuntimeSteeringText(notice.modelInstruction), notice.level).toBe(true);
  });

  it("knows every header that the notes to the model begin with", () => {
    const here = import.meta.dirname;
    const sources = [path.join(here, ".."), here, path.join(here, "../../../../core/src")].flatMap((folder) =>
      readdirSync(folder).filter((name) => /\.tsx?$/u.test(name) && !/\.test\.|test-helper|resumed-transcript/u.test(name)).map((name) => path.join(folder, name)));
    const written = sources.flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/["`](\[(?:implementation|browser|structured-row|answer contract|candidate resolution) [^\]\n]*\])/gu)].map(([, header]) => header!));
    expect(written.length).toBeGreaterThan(25);
    expect([...new Set(written)].filter((header) => !isRuntimeSteeringText(`${header} more`))).toEqual([]);
  });

  it("keeps user messages that merely start with a bracket", () => {
    for (const text of ["[1] fix the parser", "[draft] notes for later", "[browser]", "[browser bug] the page is blank", "[implementation notes] see below", "[candidate resolution ideas] one", "[x] done\n[ ] todo", "[implementation] plan"]) {
      expect(isRuntimeSteeringText(text), text).toBe(false);
    }
  });

  it("repaints a compaction summary as a labelled summary row with its stored text", () => {
    const stored = `${COMPACT_SUMMARY_HEADER}\nThe user asked for X; we did Y.`;
    const resumed = resumedConversationMessages([
      { role: "user", content: stored },
      { role: "user", content: "next question" },
    ], [{ fromTurn: 1, toTurn: 3 }, {}]);
    expect(resumed.map((message) => `${message.role}:${message.text}`)).toEqual([
      `system:summary (turns 1–3)\n${stored}`,
      "user:next question",
      "system:No answer came to this message. /continue asks it again.",
    ]);
    expect(resumed[0]?.compactionSummary).toEqual({ label: "summary (turns 1–3)", text: stored });
  });

  it("labels a summary row by the turns it folded, or plainly when the count was not kept", () => {
    expect(compactionSummaryLabel({ fromTurn: 1, toTurn: 2 })).toBe("summary (turns 1–2)");
    expect(compactionSummaryLabel({ fromTurn: 4, toTurn: 4 })).toBe("summary (turn 4)");
    expect(compactionSummaryLabel({})).toBe("summary");
    expect(compactionSummaryLabel(undefined)).toBe("summary");
  });
});

describe("a long message of the person, on the screen of a chat that is opened again", () => {
  const user = (text: string) => ({ id: "resumed-1", role: "user" as const, text });

  it("shows how it begins and ends, and how much there is", () => {
    const rows = Array.from({ length: 300 }, (_, at) => `row ${at + 1}`);
    expect(shortOnScreen(user(`${rows.join("\n")}\n\n`)).text).toBe("row 1\nrow 2\n[297 more lines — sent in full]\nrow 300");
    const wide = [...rows.slice(0, 30).map((row) => row + "x".repeat(900)), "Why? 🙂"];
    expect(shortOnScreen(user(wide.join("\n"))).text.split("\n").map((row) => Array.from(row).length)).toEqual([200, 200, 30, 6]);
    const single = `begin${"🙂".repeat(5_000)} what is this?`;
    const short = shortOnScreen(user(single)).text;
    expect(short).toMatch(/^begin(?:🙂)+\n\[4,619 more letters — sent in full\]\n(?:🙂)+ what is this\?$/u);
  });

  it("leaves a message of a usual length, and every answer, as it is", () => {
    const short = user(Array.from({ length: 20 }, (_, at) => `row ${at}`).join("\n"));
    expect(shortOnScreen(short)).toBe(short);
    const answer = { id: "resumed-2", role: "assistant" as const, text: "row\n".repeat(300) };
    expect(shortOnScreen(answer)).toBe(answer);
  });

  it("unwraps unbounded /goal start prompts and hides internal goal-round scaffolds on reopen", () => {
    const rows = resumedConversationMessages([
      {
        role: "user",
        content: "Standing objective: move all 40 pages to the new cart\n\nThis is autonomous iteration 1. End your reply with [[goal-met]].",
      },
      { role: "assistant", content: "Migrated 10 pages." },
      {
        role: "user",
        content: "Continue the standing objective: move all 40 pages to the new cart\n\nThis is autonomous iteration 2. End your reply with [[goal-met]].",
      },
      { role: "assistant", content: "Migrated 20 pages." },
    ]);
    expect(rows.map((r) => [r.role, r.text])).toEqual([
      ["user", "move all 40 pages to the new cart"],
      ["assistant", "Migrated 10 pages."],
      ["assistant", "Migrated 20 pages."],
    ]);
  });
});
