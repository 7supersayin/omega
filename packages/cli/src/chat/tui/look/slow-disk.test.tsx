/** A disk that takes its time, or does not answer at all: Omega goes on, the page says so, and Esc always leads back. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Text, useInput } from "ink";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FileOfChat, lookForFilesIn } from "../answer-files.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import { openPieces } from "./file-pieces.js";
import { type LookedPage, LookPage, pageFor, useLookedPages } from "./look-page.js";

/** Every question that Omega asks this disk beside the drawing waits here while it hangs. */
const disk = vi.hoisted(() => ({
  hangs: false,
  waiting: [] as (() => void)[],
  /** The name as the disk itself writes it. */
  names: new Map<string, string>(),
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const { promisify: promised } = await import("node:util");
  const slow = (name: "read" | "lstat" | "stat" | "open" | "realpath"): unknown => {
    const asks = promised(fs[name] as never) as (...given: unknown[]) => Promise<unknown>;
    return Object.assign(() => undefined, {
      [promised.custom]: async (...given: unknown[]): Promise<unknown> => {
        if (disk.hangs) await new Promise<void>((answer) => void disk.waiting.push(answer));
        return asks(...given);
      },
    });
  };
  const native = promised(fs.realpath.native);
  const realpathOf = Object.assign(slow("realpath") as object, {
    native: Object.assign(() => undefined, {
      [promised.custom]: async (file: string): Promise<string> =>
        disk.names.get(file) ?? native(file),
    }),
  });
  return {
    ...fs,
    read: slow("read"),
    lstat: slow("lstat"),
    stat: slow("stat"),
    open: slow("open"),
    realpath: realpathOf,
  };
});

const answers = async (): Promise<void> => {
  disk.hangs = false;
  for (let more = disk.waiting.splice(0); more.length > 0; more = disk.waiting.splice(0)) {
    for (const answer of more) answer();
    await pause(5);
  }
};
const { render, cleanup } = createTrackedInkRenderer();
const pause = (ms = 30): Promise<void> => new Promise((done) => setTimeout(done, ms));

let shop: string;
beforeEach(() => {
  shop = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-slow-disk-")));
  lookForFilesIn({ folders: () => [shop], home: path.join(shop, "home"), env: {} });
});
afterEach(async () => {
  await answers();
  cleanup();
  disk.names.clear();
  lookForFilesIn(undefined);
  rmSync(shop, { recursive: true, force: true });
});

const file = (name: string, text: string | Buffer): FileOfChat => {
  writeFileSync(path.join(shop, name), text);
  return { name, path: path.join(shop, name), showsItself: false };
};
/** Omega works meanwhile. */
const tally = {
  subscribe: () => () => undefined,
  getSnapshot: (
    (view) => () =>
      view
  )({
    showsText: false,
    rows: [
      { first: false, mark: "", text: "Read cart.js", warn: false, look: "step" },
      { first: true, mark: "●", text: "Running npm test · 9s", end: " · 9s", warn: false },
    ],
  } as const),
};
type Page = LookedPage | { readonly kind: "file" | "files" };

/** The list, the page that Enter turns to, and the card, as the list under Down puts them together. */
function show(one: FileOfChat) {
  const done: string[] = [];
  const Lists = () => {
    const [page, turnTo] = useLookedPages(useState<Page | undefined>({ kind: "files" }));
    useInput((_, key) => {
      if (page?.kind === "look") return;
      if (key.return && page?.kind === "file") done.push("chosen on the card");
      else if (key.return) turnTo(pageFor(one, { files: [one], isCut: false }));
      else if (key.escape) turnTo(undefined);
    });
    if (page?.kind !== "look") return <Text>{page === undefined ? "the chat" : page.kind}</Text>;
    return (
      <LookPage
        page={page}
        turnTo={turnTo as never}
        theme={defaultTuiTheme}
        columns={90}
        rows={26}
        motion="full"
        fileChoices={() => []}
        showLines={() => undefined}
        onText={() => undefined}
        tally={tally}
      />
    );
  };
  const view = render(<Lists />);
  return {
    done,
    rows: () => (view.lastFrame() ?? "").split("\n"),
    press: async (key: string): Promise<void> => {
      view.stdin.write(key);
      await pause(key === "\u001b" ? 60 : 20);
    },
  };
}
const ENTER = "\r";
const ESC = "\u001b";

describe("a disk that does not answer", () => {
  it("says that it reads, as high as the page of the file, and Esc leads back", async () => {
    const list = show(file("far.txt", "one\ntwo\n"));
    disk.hangs = true;
    await list.press(ENTER);
    // Mostly the file is there before anybody sees that it was not: nothing blinks.
    expect(list.rows()).toEqual(["files"]);
    await vi.waitFor(() =>
      expect(list.rows().at(-1)).toMatch(/^ +Reading … · Esc back {3,}Running npm test · 9s/u),
    );
    expect([list.rows().length, list.rows()[0]?.trim()]).toEqual([25, "far.txt"]);
    await list.press(ESC);
    expect(list.rows()).toEqual(["files"]);
    // What comes too late does not come over what somebody does by then.
    await answers();
    await pause(60);
    expect(list.rows()).toEqual(["files"]);
    await list.press(ENTER);
    await vi.waitFor(() => expect(list.rows()[1]).toMatch(/^ +1 {2}one/u));
    expect(list.rows()).toHaveLength(25);
  });

  it("shows the file by itself when it comes after all, and a card not under a key that is pressed", async () => {
    const list = show(file("a.bin", Buffer.from([0, 1, 2])));
    disk.hangs = true;
    await list.press(ENTER);
    await vi.waitFor(() => expect(list.rows().at(-1)).toContain("Reading …"));
    void answers();
    for (let held = 0; held < 12; held += 1) await list.press(ENTER);
    expect([list.done, list.rows().at(-1)?.trim().slice(0, 20)]).toEqual([
      [],
      "Reading … · Esc back",
    ]);
    await vi.waitFor(() => expect(list.rows()).toEqual(["file"]));
    await list.press(ENTER);
    expect(list.done).toEqual(["chosen on the card"]);
  });

  it("keeps the last screen while one goes on, says so, and goes there when the part has come", async () => {
    const lines = Array.from({ length: 90_000 }, (_, at) => `row ${at + 1} of a long table\n`);
    const list = show(file("long.csv", lines.join("")));
    await list.press(ENTER);
    await vi.waitFor(() => expect(list.rows()[0]).toContain("90,000 lines"));
    const before = list.rows();
    disk.hangs = true;
    await list.press("4");
    await list.press("5");
    for (const digit of "000") await list.press(digit);
    await list.press(ENTER);
    expect(list.rows().slice(1, -1)).toEqual(before.slice(1, -1));
    await vi.waitFor(() => expect(list.rows().at(-1)).toContain("Reading … · Esc back"));
    await answers();
    await vi.waitFor(() => expect(list.rows().join("\n")).toContain("row 45000 of a long table"));
    expect(list.rows().at(-1)).toContain("Up and Down read");
    disk.hangs = true;
    await list.press("\u001b[H");
    await list.press(ESC);
    expect(list.rows()).toEqual(["files"]);
  });

  it("never waits with more than one question for a file, nor for more than two files", async () => {
    const files = ["a", "b", "c", "d"].map((name) => file(`${name}.txt`, "one\n").path);
    disk.hangs = true;
    const all = files.map((one) => ({ one, isOpen: false }));
    for (const each of all) {
      void openPieces(each.one, { folders: [shop] }).then(() => {
        each.isOpen = true;
      });
      await pause(450);
    }
    expect(disk.waiting).toHaveLength(2);
    await answers();
    await vi.waitFor(() => expect(all.every(({ isOpen }) => isOpen)).toBe(true));
  });
});

it("lets a person leave while a disk hangs, after everything else that happens at the end", async () => {
  const before = process.rawListeners("exit");
  const one = file("far.txt", "one\n").path;
  disk.hangs = true;
  const opening = openPieces(one, { folders: [shop] });
  await pause(100);
  expect(process.rawListeners("exit")).toEqual(before);
  await pause(400);
  const [ends] = process.rawListeners("exit").filter((listener) => !before.includes(listener));
  const done: string[] = [];
  const says = (): void => void done.push("says how one goes on");
  process.once("exit", says);
  const kill = vi.spyOn(process, "kill").mockImplementation((_, signal) => {
    done.push(String(signal));
    return true;
  });
  const forgets = vi.spyOn(process, "removeAllListeners").mockReturnValue(process);
  try {
    Reflect.apply(ends as (code: number) => void, process, [0]);
  } finally {
    kill.mockRestore();
    forgets.mockRestore();
    process.off("exit", says);
  }
  expect(done).toEqual(["says how one goes on", "SIGINT", "SIGKILL"]);
  await answers();
  const pieces = await opening;
  if (!("why" in pieces)) pieces.close();
  expect(process.rawListeners("exit")).toEqual(before);
});

it("asks the disk itself for the name: one that leads to a protected file stays closed", async () => {
  const short = file("SECRE~1.txt", "nobody may see this\n").path;
  disk.names.set(short, path.join(shop, "secrets", "note.txt"));
  expect(await openPieces(short, { folders: [shop] })).toEqual({ why: "closed" });
});
