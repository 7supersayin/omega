// A reply's chunk count is a record, not a gate: a failed record never stops the later chunks.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SendResult } from "@omega/gateway";
import { agentStepRecord, stopped, STOPPED_LINE } from "../../../fixtures/agent-step-record.js";
import { ChannelInbox } from "./channel-inbox.js";
import { cutAtWord, markedIncomplete, recordReplyPreview, runReply, sendFinalOverPreview, sendReplyChunks, wholeWords } from "./channel-send.js";

afterEach(() => { vi.restoreAllMocks(); });
const input = { channel: "telegram" as const, installation: "installation-one", eventId: "event-one", threadKey: "thread-key", payload: { text: "question" } };

describe("sendReplyChunks", () => {
  it("sends every chunk when the progress record fails, and reports it once", async () => {
    const lines: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write);
    const inbox = new ChannelInbox(), item = inbox.admit(input), sent: string[] = [];
    vi.spyOn(inbox, "setCursor").mockImplementation(() => { throw new Error("database is locked"); });
    await sendReplyChunks({ inbox, item, platform: "Telegram", chunks: ["a", "b", "c"], signal: new AbortController().signal, fail: () => new Error("refused"),
      send: async (text): Promise<SendResult> => { sent.push(text); return { success: true }; } });
    expect(sent).toEqual(["a", "b", "c"]);
    expect(lines).toEqual(["omega serve: channel reply progress not recorded\n"]);
  });
});

describe("wholeWords and cutAtWord", () => {
  it("shows whole words only: a trailing partial word waits for the rest of it", () => {
    expect(wholeWords("The answer is because its")).toBe("The answer is because");
    expect(wholeWords("The answer is done.")).toBe("The answer is done.");
    expect(wholeWords("The answer is done ")).toBe("The answer is done");
    expect(wholeWords("Plan B pays f")).toBe("Plan B pays");
    expect(wholeWords("Hello")).toBe("");
  });
  it("keeps a long text without spaces, which only a script written without spaces gives", () => {
    const text = "あ".repeat(60);
    expect(wholeWords(text)).toBe(text);
  });
  it("cuts at a word and ends with an ellipsis, not inside a word or a surrogate pair", () => {
    expect(cutAtWord("alpha beta gamma delta", 14)).toBe("alpha beta…");
    expect(cutAtWord("alpha beta", 40)).toBe("alpha beta");
    const cut = cutAtWord("ab 😀😀😀😀😀😀", 6);
    expect(cut.endsWith("…")).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(cut)).toBe(false);
  });
  it("keeps the shown text whole-worded under the incomplete line, and cuts it at a word when both do not fit", () => {
    const kept = markedIncomplete("The plan pays f", "failed", 4096);
    expect(kept.startsWith("The plan pays\n\n— ")).toBe(true);
    const cut = markedIncomplete("one two three four five six seven eight nine ten ".repeat(8), "empty", 160);
    expect(cut.length).toBeLessThanOrEqual(160);
    expect(/(one|two|three|four|five|six|seven|eight|nine|ten)…\n\n— /.test(cut)).toBe(true);
  });
});

describe("sendFinalOverPreview under a throttle", () => {
  const preview = { id: "900" };
  const setup = () => {
    const inbox = new ChannelInbox(), item = inbox.admit(input); recordReplyPreview(inbox, item, preview);
    return { inbox, item };
  };
  it("retries a throttled final edit up to five times, honouring Retry-After, before it gives up on the edit", async () => {
    const { inbox, item } = setup(); let edits = 0; const sent: string[] = [];
    await sendFinalOverPreview({ inbox, item, chunks: ["final"], signal: new AbortController().signal, fail: () => new Error("refused"),
      edit: async (): Promise<SendResult> => { edits += 1; return edits < 6 ? { success: false, retryable: true, retryAfterMs: 1 } : { success: true }; },
      send: async text => { sent.push(text); return { success: true }; } });
    expect(edits).toBe(6); expect(sent).toEqual([]);
  });
  it("sends the final as a new message and removes the draft when the edit is throttled for longer than 30 seconds", async () => {
    const { inbox, item } = setup(); let edits = 0; const sent: string[] = [], removed: string[] = [];
    const began = Date.now();
    await sendFinalOverPreview({ inbox, item, chunks: ["final"], signal: new AbortController().signal, fail: () => new Error("refused"),
      edit: async (): Promise<SendResult> => { edits += 1; return { success: false, retryable: true, retryAfterMs: 45_000 }; },
      send: async text => { sent.push(text); return { success: true }; }, remove: async p => { removed.push(p.id); } });
    expect(edits).toBe(1); expect(sent).toEqual(["final"]); expect(removed).toEqual(["900"]); expect(Date.now() - began).toBeLessThan(2_000);
  });
  it("retries a throttled final send up to five times", async () => {
    const inbox = new ChannelInbox(), item = inbox.admit({ ...input, eventId: "event-two" }); let sends = 0;
    await sendFinalOverPreview({ inbox, item, chunks: ["final"], signal: new AbortController().signal, fail: () => new Error("refused"),
      edit: async (): Promise<SendResult> => ({ success: false }),
      send: async (): Promise<SendResult> => { sends += 1; return sends < 6 ? { success: false, retryable: true, retryAfterMs: 1 } : { success: true }; } });
    expect(sends).toBe(6);
  });
});

describe("runReply", () => {
  const agent = (text: string, stop = false) => ({ kind: "agent", output: agentStepRecord(text, "greeter", stop ? stopped : {}) });
  const run = (output: unknown, ...steps: unknown[]) => ({ status: "succeeded", output, steps });
  const text = (value: string) => ({ type: "text", text: value });
  const line = text(STOPPED_LINE), LOOK = "Let me look.";

  it.each<[string, unknown, unknown[], unknown[]]>([
    ["is the agent's text", LOOK, [agent(LOOK, true)], [text(LOOK), line]],
    ["holds the agent's text", `Answer: ${LOOK}`, [agent(LOOK, true)], [text(`Answer: ${LOOK}`), line]],
    ["is empty, as the agent said nothing", "", [agent("", true)], [line]],
    ["is an empty list of parts", [], [agent("", true)], [line]],
    ["is empty and a tool after the silent agent returned no text", "", [agent("", true), { kind: "tool", output: { stored: 1 } }, { kind: "map", output: [1] }], [line]],
    ["has a file beside the text", [text(LOOK), { type: "image", url: "https://example.test/a.png" }], [agent(LOOK, true)], [text(LOOK), { type: "image", url: "https://example.test/a.png" }, line]],
    ["ends in an open code block", "```js\nlet a", [agent("```js\nlet a", true)], [text("```js\nlet a"), text("```"), line]],
    ["is a text that an agent before it had answered with too", LOOK, [agent(LOOK), agent(LOOK, true)], [text(LOOK), line]],
    ["is a text that a later stopped agent had said too", LOOK, [agent(LOOK, true), agent(LOOK, true)], [text(LOOK), line]],
    ["is the agent's text in parts", LOOK, [{ kind: "agent", output: agentStepRecord([text(LOOK)] as never, "greeter", stopped) }], [text(LOOK), line]],
    ["is the text of a record that a nested workflow handed on", LOOK, [{ ...agent(LOOK, true), kind: "workflow" }], [text(LOOK), line]],
    ["is empty and the agent's record holds no parts", "", [{ kind: "agent", output: agentStepRecord([], "greeter", stopped) }], [line]]
  ])("adds the line about a stopped agent when the output %s", (_name, output, steps, parts) => {
    expect(runReply(run(output, ...steps))).toEqual(parts);
  });

  it.each<[string, unknown, unknown[]]>([
    ["no agent was stopped", LOOK, [agent(LOOK)]],
    ["a later agent answered", "It is open.", [agent(LOOK, true), agent("It is open.")]],
    ["a later agent answered with the same words", LOOK, [agent(LOOK, true), agent(LOOK)]],
    ["another agent answered and quotes the words", `It said: ${LOOK}`, [agent(`It said: ${LOOK}`), agent(LOOK, true)]],
    ["a later agent had nothing to say", "", [agent("", true), agent("")]],
    ["the stopped agent said nothing and a tool wrote the reply", "Sent.", [agent("", true), { kind: "tool", output: { stored: 1 } }]],
    ["a tool wrote the reply", `Sent: ${LOOK}`, [agent(LOOK, true), { kind: "tool", output: { content: `Sent: ${LOOK}` } }]],
    ["a nested workflow gave the reply", LOOK, [agent(LOOK, true), { kind: "workflow", output: LOOK }]],
    ["the workflow returns an object of its own", { answer: LOOK }, [agent(LOOK, true)]]
  ])("leaves the output as it is when %s", (_name, output, steps) => {
    expect(runReply(run(output, ...steps))).toBe(output);
  });

  it("leaves the output of a run that did not succeed, or whose steps are not known, as it is", () => {
    expect(runReply({ ...run(LOOK, agent(LOOK, true)), status: "failed" })).toBe(LOOK);
    expect(runReply({ status: "succeeded", output: LOOK })).toBe(LOOK);
  });
});
