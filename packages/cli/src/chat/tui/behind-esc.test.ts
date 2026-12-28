import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInputParser } from "./ink-input-parser.test-helper.js";
import { goesOn, isAltMove, isEscKey, partsOf } from "./behind-esc.js";
import {
  createTerminalInputGuard,
  installTerminalInputGuard,
  questionOnScreen,
} from "./terminal-input-guard.js";

const ESC = "\u001b";
/** The newer codes carry Shift, Alt, Ctrl and the locks: 129 is Num Lock, 65 Caps Lock, 193 both. */
const ESCAPES = {
  "an old terminal": ESC,
  "a new one": `${ESC}[27u`,
  "a new one with Num Lock": `${ESC}[27;129u`,
  "a new one with Caps Lock": `${ESC}[27;65u`,
  "a new one with both locks, held down": `${ESC}[27;193:2u`,
  "a new one with Shift": `${ESC}[27;2u`,
  "a new one with its text": `${ESC}[27;;27u`,
  "a new one with every field": `${ESC}[27::27;129:1;27u`,
  "xterm's other codes": `${ESC}[27;1;27~`,
  Windows: `${ESC}[27;1;27;1;0;1_`,
} as const;
/** Everything that moves a mark or answers, as terminals send it. */
const BEHIND = {
  Down: `${ESC}[B`,
  Up: `${ESC}[A`,
  Right: `${ESC}[C`,
  Left: `${ESC}[D`,
  "Down of the number pad": `${ESC}OB`,
  "Up of the number pad": `${ESC}OA`,
  "Shift+Down": `${ESC}[1;2B`,
  Tab: "\t",
  "Shift+Tab": `${ESC}[Z`,
  Home: `${ESC}[H`,
  End: `${ESC}[F`,
  PageUp: `${ESC}[5~`,
  PageDown: `${ESC}[6~`,
  "a click": `${ESC}[<0;5;7M`,
  "1": "1",
  y: "y",
  yes: "yes",
  p: "p",
  Space: " ",
  "Esc again": ESC,
  O: "O",
  "[": "[",
  "]": "]",
  "\\": "\\",
  nothing: "",
} as const;

/** What Ink makes of a read: a cut sequence waits, and stands alone when nothing follows it at once. */
async function send(emitter: EventEmitter, reads: readonly string[], gapMs = 0): Promise<void> {
  const parser = createInputParser();
  for (const read of reads) {
    for (const event of parser.push(read)) emitter.emit("input", event);
    if (gapMs > 0) {
      await vi.advanceTimersByTimeAsync(0);
      const left = parser.flushPendingEscape();
      if (left !== undefined) emitter.emit("input", left);
      await vi.advanceTimersByTimeAsync(gapMs);
    }
  }
  const left = parser.flushPendingEscape();
  if (left !== undefined) emitter.emit("input", left);
}

/** Some of the forms reach the handlers as another one, which Ink knows. */
const asHeard = (event: string): string =>
  /_$|^\u001b\[27:/u.test(event) ? ESC : /~$|;;/u.test(event) ? `${ESC}[27;1u` : event;

/** What is still on the screen when a test fails. */
const ends: (() => void)[] = [];
/** Questions one behind the other, as they stand in the chat: a key goes to the one that is on the screen, and an Esc closes it at once. */
function questions(count: number, isKnown = true) {
  const emitter = new EventEmitter();
  const heard: string[] = [];
  let left = count;
  let close = count > 0 && isKnown ? questionOnScreen() : () => {};
  const toBox: string[] = [];
  emitter.on("input", (event: string) => {
    if (left === 0) return void toBox.push(event);
    heard.push(event);
    if (!isEscKey(event)) return;
    close();
    left -= 1;
    close = left > 0 && isKnown ? questionOnScreen() : () => {};
  });
  const guard = createTerminalInputGuard({
    exitWindowMs: 1_500,
    onExit: () => {},
    metaChordIsLive: () => false,
    takesText: () => left === 0,
    isAsked: () => !isKnown && left > 0,
  });
  const uninstall = installTerminalInputGuard(emitter, guard, (error) => {
    throw error;
  });
  const end = (): void => {
    uninstall();
    close();
    close = () => {};
  };
  ends.push(end);
  return { emitter, heard, toBox, end };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  for (const end of ends.splice(0)) end();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(Object.entries(ESCAPES))("an Esc at a question, from %s", (_terminal, escape) => {
  it.each(Object.entries(BEHIND))(
    "is all that counts of one read with %s and Enter behind it",
    async (_key, key) => {
      for (const enter of ["\r", "\n", `${ESC}[13u`, "\r\r", ""])
        for (const more of ["", BEHIND.Down, BEHIND.Up]) {
          const { emitter, heard, toBox, end } = questions(2);
          await send(emitter, [escape + key + more + enter]);
          await vi.advanceTimersByTimeAsync(1_000);
          // The beginning of a sequence alone can be a report of the mouse that was cut there: it answers nothing.
          const isCut = escape === ESC && /^[[\]]$/u.test(key + more + enter);
          expect(
            heard.filter((event) => !isCut || event !== ESC + key),
            JSON.stringify(escape + key + more + enter),
          ).toEqual(isCut ? [] : [asHeard(escape)]);
          expect(toBox).toEqual([]);
          end();
        }
    },
  );

  it.each([0, 1, 12])("wherever the read is cut, with %i ms between the pieces", async (gapMs) => {
    for (const key of [
      BEHIND.Down,
      BEHIND.Up,
      BEHIND["Down of the number pad"],
      BEHIND.PageDown,
      "1",
      "y",
    ]) {
      const all = `${escape}${key}\r`;
      // An Esc of three bytes that is cut itself is none: only what stands behind it is cut.
      const cuts = Array.from(
        { length: all.length - escape.length },
        (_, at) => at + escape.length,
      );
      const pieces = [
        ...cuts.map((at) => [all.slice(0, at), all.slice(at)]),
        [escape, ...all.slice(escape.length)],
      ];
      for (const reads of pieces) {
        const { emitter, heard, end } = questions(2);
        await send(emitter, reads, gapMs);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(heard, JSON.stringify(reads)).toEqual([asHeard(escape)]);
        end();
      }
    }
  });
});

it("reads on behind an Esc for as long as the program is held up", async () => {
  const { emitter, heard, end } = questions(2);
  const clock = vi.spyOn(performance, "now");
  let now = 1_000;
  clock.mockImplementation(() => now);
  emitter.emit("input", ESC);
  for (const event of [BEHIND.Down, BEHIND.Down, "\r"]) {
    now += 250; // the timer that comes now is late: more can still be unread
    await vi.advanceTimersByTimeAsync(35);
    emitter.emit("input", event);
  }
  now += 35;
  await vi.advanceTimersByTimeAsync(35);
  now += 35;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(heard).toEqual([ESC]);
  end();
});

it("keeps every ordinary answer, also typed fast", async () => {
  for (const keys of [
    ["\r"],
    [BEHIND.Down, "\r"],
    [BEHIND.Down, BEHIND.Down, "\r"],
    ["y"],
    ["1"],
    ["1", "\r"],
    [BEHIND["Up of the number pad"], "\r"],
  ]) {
    const { emitter, heard, end } = questions(1);
    for (const event of keys) emitter.emit("input", event);
    await vi.advanceTimersByTimeAsync(100);
    expect(heard).toEqual(keys);
    end();
  }
});

it("takes keys again a moment after an Esc", async () => {
  const { emitter, heard, end } = questions(2);
  emitter.emit("input", ESC);
  await vi.advanceTimersByTimeAsync(60);
  emitter.emit("input", BEHIND.Down);
  emitter.emit("input", "\r");
  expect(heard).toEqual([ESC, BEHIND.Down, "\r"]);
  end();
});

it("gives a text behind the last question to the box, with its Enter, and no key before it", async () => {
  const { emitter, heard, toBox, end } = questions(1);
  await send(emitter, [`${ESC}${BEHIND.Down}\rhello`, BEHIND.Left, "\r"]);
  await vi.advanceTimersByTimeAsync(100);
  expect(heard).toEqual([ESC]);
  expect(toBox).toEqual(["hello", BEHIND.Left, "\r"]);
  end();
});

it("lets Ctrl+C, a paste and the answers of the terminal through", () => {
  for (const part of [
    "\u0003",
    `${ESC}[99;5u`,
    `${ESC}[200~yes\r${ESC}[201~`,
    `${ESC}[?62;22c`,
    `${ESC}[12;40R`,
    `${ESC}[I`,
    `${ESC}]11;rgb:0/0/0\u0007`,
  ])
    for (const isAsked of [true, false])
      expect(goesOn(part, { isAsked, isText: false })).toBe(part);
  expect(goesOn("yes\u0003", { isAsked: true, isText: false })).toBe("\u0003");
});

it("keeps a paste behind an Esc whole, and it answers nothing", async () => {
  for (const count of [1, 2]) {
    const { emitter, heard, toBox, end } = questions(count);
    await send(emitter, [`${ESC}${BEHIND.Down}${ESC}[200~yes\r1\r${ESC}[201~\r`]);
    await vi.advanceTimersByTimeAsync(1_000);
    const got = count === 1 ? toBox : heard.slice(1);
    expect(got.slice(0, 3)).toEqual([`${ESC}[200~`, "yes\r1\r", `${ESC}[201~`]);
    expect(got.slice(3)).toEqual([]);
    end();
  }
});

it("types nothing of a report of the mouse that was cut behind its first sign", async () => {
  for (const reads of [["[<0;5;7M"], ["[<0;5", ";7M"], ["[<0;5;7M", "\r"]]) {
    const { emitter, heard, toBox, end } = questions(1);
    emitter.emit("input", ESC);
    for (const read of reads) emitter.emit("input", read);
    await vi.advanceTimersByTimeAsync(100);
    expect(heard).toEqual([ESC]);
    expect(toBox).toEqual([`${ESC}[<0;5;7M`]); // the chat hears of the click, as without a question
    end();
  }
});

it("does not wait for a wheel that still runs", async () => {
  const report = `${ESC}[<64;5;7M`;
  for (const count of [1, 2]) {
    const { emitter, heard, toBox, end } = questions(count);
    emitter.emit("input", ESC);
    emitter.emit("input", "hi");
    for (let turn = 0; turn < 10; turn += 1) {
      emitter.emit("input", report);
      await vi.advanceTimersByTimeAsync(8);
    }
    // A turn behind that is one like any other.
    expect(heard.filter((event) => event !== report)).toEqual([ESC]);
    expect(heard[1] ?? "").not.toBe("hi");
    expect(toBox.filter((event) => event !== report)).toEqual(count === 1 ? ["hi"] : []);
    end();
  }
});

it.each([
  ["alone", ""],
  ["behind an Esc", ESC],
])("gives an answer of the terminal on as Ink does, %s", async (_where, before) => {
  for (const [answer, events] of [
    [`${ESC}]11;rgb:ffff/ffff/ffff\u0007`, [`${ESC}]`, "11;rgb:ffff/ffff/ffff\u0007"]],
    [`${ESC}]11;rgb:ffff/ffff/ffff${ESC}\\`, [`${ESC}]`, "11;rgb:ffff/ffff/ffff", `${ESC}\\`]],
  ] as const) {
    const heardByFilter: string[] = [];
    const emitter = new EventEmitter();
    const close = questionOnScreen();
    const replies = {
      filter: (event: string) => (heardByFilter.push(event), event === ESC ? event : undefined),
    };
    const guard = createTerminalInputGuard({ exitWindowMs: 1_500, onExit: () => {}, replies });
    const uninstall = installTerminalInputGuard(emitter, guard, () => {});
    await send(emitter, [before + answer]);
    if (before === "") expect(heardByFilter).toEqual(events); // at once: the start may be waiting for it
    await vi.advanceTimersByTimeAsync(100);
    expect(heardByFilter).toEqual([...(before === "" ? [] : [ESC]), ...events]);
    uninstall();
    close();
  }
});

it("one more Esc behind the last question goes to the chat, which stops the work with it", async () => {
  const { emitter, heard, toBox, end } = questions(1);
  await send(emitter, [`${ESC}${ESC}${BEHIND.Down}\r`]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(heard).toEqual([ESC]);
  expect(toBox).toEqual([ESC]);
  end();
});

it("an Esc of the newer codes that is cut itself is that Esc, wherever it was cut", async () => {
  for (const escape of [`${ESC}[27u`, `${ESC}[27;129u`, `${ESC}[27;1;27~`])
    for (let cut = 2; cut < escape.length; cut += 1)
      for (const [behind, enter] of [
        [BEHIND.Down, "\r"],
        ["", "\r"],
        ["\n", "\r"],
        [`${ESC}OA`, "\r"],
      ] as const)
        for (const gapMs of [0, 4]) {
          const { emitter, heard, end } = questions(2);
          await send(emitter, [escape.slice(0, cut), escape.slice(cut) + behind, enter], gapMs);
          await vi.advanceTimersByTimeAsync(1_000);
          expect(heard, JSON.stringify([escape, cut, behind, gapMs])).toEqual([asHeard(escape)]);
          end();
        }
});

describe("behind an Esc that closes a list", () => {
  it.each([
    ["an arrow", BEHIND.Down, [BEHIND.Down]],
    ["two arrows", BEHIND.Down + BEHIND.Up, [BEHIND.Down, BEHIND.Up]],
    ["PageDown", BEHIND.PageDown, [BEHIND.PageDown]],
    ["a digit", "3", ["3"]],
    ["words", "3 bugs", ["3 bugs"]],
    ["one more Esc", ESC, [ESC]],
    ["a click", BEHIND["a click"], []],
    ["nothing", "", []],
  ])("%s goes on, and an Enter chooses nothing", async (_name, keys, goOn) => {
    for (const enter of ["\r", "\n", `${ESC}[13u`, ""])
      for (const gapMs of [0, 12]) {
        const { emitter, heard, toBox, end } = questions(2, false);
        await send(
          emitter,
          gapMs === 0 ? [ESC + keys + enter] : [ESC, keys, enter].filter((read) => read !== ""),
          gapMs,
        );
        await vi.advanceTimersByTimeAsync(1_000);
        expect([...heard, ...toBox], JSON.stringify([keys, enter, gapMs])).toEqual([ESC, ...goOn]);
        end();
      }
  });

  it("nothing goes on to a question that has come meanwhile", async () => {
    const { emitter, heard, end } = questions(2, false);
    emitter.emit("input", ESC);
    const close = questionOnScreen();
    for (const event of [BEHIND.Down, "1", "\r"]) emitter.emit("input", event);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(heard).toEqual([ESC]);
    close();
    end();
  });

  it("a key that comes while the program is held up is late and not lost", async () => {
    const { emitter, heard, end } = questions(2, false);
    const clock = vi.spyOn(performance, "now");
    let now = 1_000;
    clock.mockImplementation(() => now);
    emitter.emit("input", ESC);
    now += 60; // the wait would be over, and its timer comes late
    await vi.advanceTimersByTimeAsync(35);
    emitter.emit("input", BEHIND.Down);
    for (let turn = 0; turn < 10; turn += 1) {
      now += 35;
      await vi.advanceTimersByTimeAsync(35);
    }
    expect(heard).toEqual([ESC, BEHIND.Down]);
    end();
  });
});

it("the next screen waits on with what stood behind an Esc, and a question on it gets nothing", async () => {
  for (const isAsked of [false, true]) {
    const emitter = new EventEmitter();
    const [first, next]: string[][] = [[], []];
    const guard = (isOpen: boolean) =>
      createTerminalInputGuard({
        exitWindowMs: 1_500,
        onExit: () => {},
        takesText: () => true,
        isAsked: () => isOpen,
      });
    const onFirst = (event: string): void => void first!.push(event);
    emitter.on("input", onFirst);
    const leave = installTerminalInputGuard(emitter, guard(true), () => {});
    for (const event of [ESC, "3", BEHIND.Down, "\r"]) emitter.emit("input", event);
    leave();
    emitter.off("input", onFirst);
    emitter.on("input", (event: string) => void next!.push(event));
    const close = isAsked ? questionOnScreen() : () => {};
    const end = installTerminalInputGuard(emitter, guard(false), () => {});
    ends.push(() => (end(), close()));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(first).toEqual([ESC]);
    expect(next).toEqual(isAsked ? [] : ["3", BEHIND.Down]);
    for (const done of ends.splice(0)) done();
  }
});

it("letting the Esc go is no Esc, and does not end the wait behind it", async () => {
  for (const locks of ["1", "129", "65"]) {
    const { emitter, heard, end } = questions(2);
    await send(emitter, [`${ESC}[27;${locks}u${ESC}[27;${locks}:3u${BEHIND.Down}\r`]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(heard).toEqual([`${ESC}[27;${locks}u`]);
    emitter.emit("input", `${ESC}[27;${locks}:3u`);
    emitter.emit("input", BEHIND.Down);
    expect(heard.slice(1)).toEqual([BEHIND.Down]);
    end();
  }
});

it("reads the records of Windows behind an Esc as the keys they are", async () => {
  const record = (key: number, sign: number, isDown = 1): string =>
    `${ESC}[${key};1;${sign};${isDown};0;1_`;
  const both = (key: number, sign: number): string => record(key, sign) + record(key, sign, 0);
  const { emitter, heard, toBox, end } = questions(1);
  await send(emitter, [both(27, 27) + both(40, 0) + both(13, 13) + both(72, 104) + both(73, 105)]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(heard).toEqual([ESC]);
  expect(toBox.join("")).toBe("hi");
  end();
});

it("puts together what was cut between two reads", () => {
  expect(partsOf([`${ESC}[`, "B", "\r"])).toEqual([`${ESC}[B`, "\r"]);
  expect(partsOf([ESC, "[", "<0;1", ";2M", "x"])).toEqual([`${ESC}[<0;1;2M`, "x"]);
});

describe("Alt and an arrow in one code", () => {
  const ALT = [
    `${ESC}[1;3B`,
    `${ESC}[1;3A`,
    `${ESC}[1;3:1B`,
    `${ESC}[1;4B`,
    `${ESC}[1;7A`,
    `${ESC}[5;3~`,
    `${ESC}[9;3u`,
    `${ESC}[57420;3u`,
  ];
  it("moves and answers nothing at a question", async () => {
    const { emitter, heard, end } = questions(1);
    for (const event of ALT) emitter.emit("input", event);
    await vi.advanceTimersByTimeAsync(100);
    expect(heard).toEqual([]);
    end();
  });

  it("is what it was everywhere else, and Shift or Ctrl are no Alt", () => {
    const { emitter, toBox, end } = questions(0);
    for (const event of ALT) emitter.emit("input", event);
    expect(toBox).toHaveLength(ALT.length);
    end();
    for (const event of [`${ESC}[1;2B`, `${ESC}[1;5A`, `${ESC}[B`, `${ESC}[5~`, `${ESC}[1;65B`])
      expect(isAltMove(event)).toBe(false);
  });
});

it("an arrow that is cut between two reads is that arrow, and no Esc", async () => {
  for (const [begun, rest] of [
    [`${ESC}[`, "B"],
    [`${ESC}O`, "B"],
  ] as const) {
    const { emitter, heard, end } = questions(1);
    emitter.emit("input", begun);
    emitter.emit("input", rest);
    await vi.advanceTimersByTimeAsync(100);
    expect(heard).toEqual([begun + rest]);
    end();
  }
});

describe("text behind an Esc at a question", () => {
  const ENTERS = ["\r", "\n", `${ESC}[13u`, `${ESC}[13;129u`, "\r\r"];

  it("an answer for that question stays in the box, a message is sent", async () => {
    for (const enter of ENTERS)
      for (const gapMs of [0, 12]) {
        for (const text of ["1", "3", "y", "yes", "no", "ok"]) {
          const { emitter, toBox, end } = questions(1);
          await send(emitter, gapMs === 0 ? [ESC + text + enter] : [ESC, text, enter], gapMs);
          await vi.advanceTimersByTimeAsync(1_000);
          expect(toBox.join(""), JSON.stringify([text, enter, gapMs])).toBe(text);
          end();
        }
        for (const text of [
          "hello",
          "use the other file",
          "/model",
          "12 files",
          "no, the other one",
        ]) {
          const { emitter, toBox, end } = questions(1);
          await send(emitter, gapMs === 0 ? [ESC + text + enter] : [ESC, text, enter], gapMs);
          await vi.advanceTimersByTimeAsync(1_000);
          expect(toBox.join(""), JSON.stringify([text, enter, gapMs])).toBe(text + enter);
          end();
        }
      }
  });

  it("goes to a list that has opened by itself as a paste, without its Enter, and a key goes nowhere", () => {
    const list = { isAsked: true, isQuestion: false, isText: false };
    const isQuestion = { isAsked: true, isQuestion: true, isText: false };
    for (const [part, text] of [
      ["3", "3"],
      ["hello\r", "hello"],
      ["3\r", "3"],
      ["\thi\n", "hi"],
    ] as const) {
      expect(goesOn(part, list)).toBe(`${ESC}[200~${text}${ESC}[201~`);
      expect(goesOn(part, isQuestion)).toBe("");
    }
    for (const part of [BEHIND.Down, BEHIND.Up, BEHIND.PageDown, "\r", "\r\r", "\t", `${ESC}[13u`])
      expect(goesOn(part, list), JSON.stringify(part)).toBe("");
  });
});
