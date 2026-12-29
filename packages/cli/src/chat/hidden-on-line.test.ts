/** The input line of the line chat, on a real readline: what stands on the screen, and what Enter sends. The keys are made up. */
import { createInterface, type Interface } from "node:readline";
import { PassThrough, Writable } from "node:stream";
import { afterEach, expect, it } from "vitest";
import { hideKeysOnLine, keysAsDots } from "./hidden-on-line.js";
import { attachPasteInput, insertPaste, submitEditedLine } from "./pasted-input.js";
import "./typed-keys.js";

const KEY = `sk-ant-api03-${"Fa1keMadeUp".repeat(7)}Zz-AbCdEfGh`;
const HIDDEN = "••••••";
const COLUMNS = 40;

let rl: Interface | undefined;
afterEach(() => rl?.close());

/** A terminal as wide as `COLUMNS`: it knows the few signs that readline moves the cursor and clears with. */
class Screen extends Writable {
  readonly isTTY = true;
  readonly columns = COLUMNS;
  /** Every text that was ever written, also what was drawn over. */
  written = "";
  private rows: string[][] = [[]];
  private at: [row: number, column: number] = [0, 0];
  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    const text = chunk.toString();
    this.written += text;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the signs of a terminal
    for (const [sign, , count, move] of text.matchAll(/\u001b\[(\?)?(\d*)([A-Za-z])|[\s\S]/gu)) {
      const [row, column] = this.at;
      const by = Number(count || 1);
      if (move === "A") this.at = [row - by, column];
      else if (move === "B") this.at = [row + by, column];
      else if (move === "C") this.at = [row, column + by];
      else if (move === "D") this.at = [row, column - by];
      else if (move === "G") this.at = [row, by - 1];
      else if (move === "J") {
        this.rows[row] = (this.rows[row] ?? []).slice(0, column);
        this.rows.length = row + 1;
      } else if (move !== undefined) continue;
      else if (sign === "\r") this.at = [row, 0];
      else if (sign === "\n") this.at = [row + 1, 0];
      else {
        const [to, place] = column === COLUMNS ? [row + 1, 0] : [row, column];
        this.rows[to] ??= [];
        while (this.rows[to]!.length < place) this.rows[to]!.push(" ");
        this.rows[to]![place] = sign;
        this.at = [to, place + 1];
      }
      this.rows[this.at[0]] ??= [];
    }
    done();
  }
  get shown(): string {
    return this.rows
      .map((row) => row.join("").trimEnd())
      .join("\n")
      .trimEnd();
  }
  get cursor(): readonly [number, number] {
    return this.at;
  }
}

function line() {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
  const screen = new Screen();
  const sent: string[] = [];
  rl = createInterface({ input, output: screen, terminal: true });
  hideKeysOnLine(rl);
  rl.setPrompt("> ");
  rl.on("line", (text) => sent.push(text));
  rl.prompt();
  const press = async (keys: string): Promise<void> => {
    for (const key of keys.match(/\u001b\[\w|[\s\S]/gu) ?? []) input.write(key);
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { rl, screen, sent, press };
}

it("hides a key while it is typed, before it is whole, and sends it as it is", async () => {
  const { screen, sent, press } = line();
  await press(KEY.slice(0, 21));
  expect(screen.shown).toBe(`> ${HIDDEN}`);
  await press(KEY.slice(21));
  expect(screen.shown).toBe(`> ${HIDDEN}`);
  expect(screen.written).not.toContain(KEY.slice(13, 23));
  await press("\r");
  expect(sent).toEqual([KEY]);
  await press("hello\r");
  expect(sent).toEqual([KEY, "hello"]);
  expect(screen.shown).toBe(`> ${HIDDEN}\n> hello`.replace("\n> ", "\n"));
});

it("draws the words around it, and the cursor stands where the next letter goes", async () => {
  const { rl, screen, sent, press } = line();
  await press("why does ");
  insertPaste(rl, KEY);
  await press(" fail");
  expect(screen.shown.replaceAll("\n", "")).toBe(`> why does ${HIDDEN} fail`);
  await press("\u001b[D\u001b[D\u007f");
  expect(screen.shown.replaceAll("\n", "")).toBe(`> why does ${HIDDEN} fil`);
  expect(screen.cursor).toEqual([0, `> why does ${HIDDEN} f`.length]);
  await press("a\u001b[H> ");
  expect(screen.shown.replaceAll("\n", "")).toBe(`> > why does ${HIDDEN} fail`);
  await press("\r");
  expect(sent).toEqual([`> why does ${KEY} fail`]);
  expect(screen.written).not.toContain(KEY.slice(13, 23));
});

it("shows a word that is no key as it is, also a long one over the edge", async () => {
  const { screen, sent, press } = line();
  const words = "git show 3f9c2a7d1e5b8046aa91c0de77f3b2d4e6a80915 and sk-learn";
  await press(words);
  expect(screen.shown.replaceAll("\n", "")).toBe(`> ${words}`);
  await press("\u007f".repeat(9));
  expect(screen.shown.replaceAll("\n", "")).toBe(`> ${words.slice(0, -9).trimEnd()}`);
  await press("\r");
  expect(sent).toEqual([words.slice(0, -9)]);
});

it("hides it in a pasted block with several lines", async () => {
  const { rl, screen, press } = line();
  attachPasteInput(rl, {
    openQuestion: () => undefined,
    onRefused: () => undefined,
    onPaste: ({ text }) => insertPaste(rl, text),
  });
  await press(`\u001b[200~first\n${KEY}\nlast\u001b[201~`);
  expect(screen.shown).toBe(`> first\n${HIDDEN}\nlast`);
  await press("\r");
  expect(screen.written).not.toContain(KEY.slice(13, 23));
});

it("does not bring a line with a key back with the arrow key, in one line or in several", async () => {
  const { rl, screen, sent, press } = line();
  await press("the first\r");
  await press(`${KEY}\r`);
  insertPaste(rl, `two\n${KEY}`);
  submitEditedLine(rl);
  expect(sent).toEqual(["the first", KEY, `two\n${KEY}`]);
  await press("\u001b[A");
  expect(screen.shown.endsWith("> the first")).toBe(true);
  await press("\r");
  expect(sent.at(-1)).toBe("the first");
});

it("shows dots for a key in a message that waits, and the words around it", () => {
  expect(keysAsDots(`why does ${KEY} fail`)).toBe(`why does ${HIDDEN} fail`);
  expect(keysAsDots("run the tests")).toBe("run the tests");
});
