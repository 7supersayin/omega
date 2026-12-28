/** The events of a service through the whole chain: the rows above the message box, the line of `/verbose`, and the busy line of the chat in lines. */
import { createRetryingModelProvider, type ModelProvider, type ModelRequest } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChatActiveTurnActivity } from "../active-turn-activity.js";
import { modelSigns, noteHeldRequests, unansweredRequest } from "../held-request.js";
import { createLiveActivityTracker } from "./live-activity-tracker.js";
import { describeLiveActivity, type LiveActivityInput } from "./live-activity.js";
import { createRunTally, type RunTally } from "./run-status.js";

const NOON = new Date(2026, 11, 25, 12, 0, 0).getTime();
let tally: RunTally;
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
  vi.setSystemTime(NOON);
});
afterEach(() => {
  tally.dispose();
  vi.useRealTimers();
});

const raw = (event: object) => ({ kind: "model.stream.raw", raw: event });
const OPEN = raw({ type: "message_start", message: {} });
const block = (type: string) =>
  raw({ type: "content_block_start", index: 0, content_block: { type } });
type Play = readonly (readonly [second: number, event: object, call?: number])[];
const CALL: Play = [
  [1, OPEN],
  [2, block("tool_use")],
  ...Array.from(
    { length: 10 },
    (_, i) =>
      [
        3 + i,
        {
          kind: "model.stream.tool_call_delta",
          index: 0,
          id: "t",
          name: "file_write",
          argumentsDelta: "x".repeat(400),
        },
        (i + 1) * 400,
      ] as const,
  ),
];
const CREATED = raw({ type: "response.created", response: { status: "in_progress" } });
const SEARCH = raw({
  type: "response.output_item.added",
  output_index: 0,
  item: { type: "web_search_call" },
});
const THOUGHT = raw({ choices: [{ delta: { reasoning_content: "Let me see" } }] });
const pings: Play = Array.from({ length: 12 }, (_, i) => [i + 1, raw({ type: "ping" })] as const);
/** A silence that is usual: no word of a fault and no advice, the light until a minute is over. */
const usual = (words: string) => (second: number, seen: Seen, last: number) => {
  expect(seen.row).toMatch(new RegExp(`^${words} · `, "u"));
  expect(seen.below).not.toMatch(/Esc|Nothing/u);
  expect(seen.isQuiet).toBe(second - last >= 60);
  expect(seen.tone).not.toBe("stalled");
};
/** A silence that is one: the light stands still after ten seconds, and the way out is named. */
const silence =
  (below: RegExp, from = 16) =>
  (second: number, seen: Seen, last: number) => {
    expect(seen.isQuiet).toBe(second - last >= 10);
    if (second - last >= from) expect(seen.below).toMatch(below);
  };
interface Seen {
  readonly row: string;
  readonly below: string;
  readonly isQuiet: boolean;
  readonly tone: string;
  readonly line: string;
}
const plays: Record<
  string,
  readonly [
    Play,
    last: number,
    check: (second: number, seen: Seen, last: number) => void,
    line: RegExp,
  ]
> = {
  "it thinks, then nothing": [
    [
      [1, OPEN],
      [2, block("thinking")],
    ],
    2,
    usual("Opus 5\\.6 is thinking"),
    /nothing more comes from Anthropic/u,
  ],
  "a text is opened, then nothing": [
    [
      [1, OPEN],
      [2, block("text")],
    ],
    2,
    usual("Opus 5\\.6 works on your message"),
    /^/u,
  ],
  "the service searches by itself, then nothing": [
    [
      [1, CREATED],
      [2, SEARCH],
    ],
    2,
    usual("Opus 5\\.6 works on your message"),
    /^/u,
  ],
  "the answer is only opened, then nothing": [
    [[1, OPEN]],
    1,
    usual("Opus 5\\.6 works on your message"),
    /Anthropic has not answered yet/u,
  ],
  "thoughts of Chat Completions, then nothing": [
    [[2, THOUGHT]],
    2,
    usual("Opus 5\\.6 is thinking"),
    /^/u,
  ],
  "a call is written, then nothing": [
    CALL,
    12,
    silence(/^Nothing has come for .*Esc stops/u),
    /^/u,
  ],
  "only signs of life, then nothing": [
    pings,
    12,
    silence(/^Nothing more has come\. Esc stops/u, 62),
    /Anthropic has not answered yet/u,
  ],
};
it.each(Object.entries(plays))(
  "%s",
  async (_name, [play, last, check, atLast]) => {
    let next: (event: object) => void = () => undefined;
    const provider = {
      id: "anthropic",
      supports: ["text"],
      generate: async () => ({ content: "" }),
      stream: async function* () {
        for (;;) yield await new Promise<object>((come) => (next = come));
      },
    } as unknown as ModelProvider;
    const events = noteHeldRequests(
      createRetryingModelProvider(provider),
      () => true,
      () => "anthropic",
    ).stream!({ agent: { id: "chat" }, messages: [], tools: [] } as unknown as ModelRequest)[
      Symbol.asyncIterator
    ]();
    const tracker = createLiveActivityTracker(NOON);
    const view = (more: Partial<LiveActivityInput> = {}) => {
      const { busySince, lastDataAt, labelSince, outputChars, phaseLabel } = tracker.snapshot();
      const wait = unansweredRequest();
      const seen = {
        now: Date.now(),
        busySince,
        lastDataAt,
        labelSince,
        outputChars,
        statusLabel: phaseLabel,
      };
      return describeLiveActivity({
        ...seen,
        tools: [],
        answerStreaming: false,
        ...(wait === undefined ? {} : { answerWait: wait }),
        ...more,
      });
    };
    tally = createRunTally({
      modelName: () => "Opus 5.6",
      signs: () => modelSigns(),
      model: () => view(),
    });
    tally.fitTo({ columns: 120, rows: 40, calm: false, key: true });
    tally.asked("why is the cart slow?");
    tally.status({ busy: true, statusLabel: "thinking" });
    tracker.status({ busy: true, statusLabel: "thinking" }, NOON);
    let line = "";
    const io = {
      stdout: {
        isTTY: true,
        columns: 120,
        write: (text: string) => {
          if (text.trim() !== "") line = text;
          return true;
        },
      },
      env: { NO_COLOR: "1" },
    };
    const activity = createChatActiveTurnActivity({
      io: io as never,
      enabled: true,
      turn: 1,
      model: "opus",
      maxAttempts: 1,
      interruptHint: "Esc stops",
      getQueueSnapshot: () =>
        ({ totals: { nextTurnInputs: 0, afterTurnCommands: 0, loopCommands: 0 } }) as never,
    });
    activity.start();
    void events.next();
    for (let second = 1; second <= last + 80; second += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      for (const [at, event, call] of play) {
        if (at !== second) continue;
        next(event);
        await vi.advanceTimersByTimeAsync(0);
        void events.next();
        await vi.advanceTimersByTimeAsync(0);
        if (call === undefined) continue;
        tracker.touch(Date.now());
        tally.writing({ id: 1, name: "file_write", chars: call, file: "index.html" });
      }
      if (second <= last + 1) continue;
      const { rows } = tally.getSnapshot();
      const first = rows.find((one) => one.first)!;
      const { tone } = view({
        aboutModel: tally.aboutModel() ?? "",
        awaitsFirstWord: tally.awaitsFirstWord(),
      });
      const seen = {
        row: first.text,
        below: rows.at(-1) === first ? "" : rows.at(-1)!.text,
        isQuiet: first.isQuiet === true,
        tone,
        line,
      };
      check(second, seen, last);
    }
    expect(line).toMatch(atLast);
    activity.stop();
    next(OPEN);
    await vi.advanceTimersByTimeAsync(0);
    await events.return?.();
  },
  60_000,
);
