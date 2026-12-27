import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { declineReasonForModel, declinedWriteRefusalReason } from "@omega/core";
import { approvalDeclineReason } from "../approval-decline-copy.js";
import { callWord } from "./call-word.js";
import { ALREADY_UNDONE } from "../undo-once.js";
import { lookAgainFirst } from "../look-again-words.js";
import { NosOfPerson } from "./no-of-person.js";
import { createRunTally, type RunTally } from "./run-status.js";
import { previewToolResult } from "./tool-output-preview.js";
import type { TuiTool } from "./types.js";

/**
 * The row that stays below an answer, after a no. A person said no to one change, and Omega then held back other steps by
 * itself: the row has to say how many did not run and how many failed, and never that the person said no to all of them.
 */
type Step = Partial<TuiTool> & { readonly name: string; readonly error?: string };

const open: RunTally[] = [];
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  for (const tally of open.splice(0)) tally.dispose();
  vi.useRealTimers();
});

/** It never began: its card comes from what core says, in the order of the chat. */
const refused = (name: string, detail: string, error: string): Step => ({
  name,
  detail,
  error,
  state: "failed",
  raw: "",
});
const FILE = "/shop/src/cart.js";
/** The person looked at the card and said no. */
const saidNo = (file = "src/cart.js"): Step =>
  refused(
    "edit_file",
    file,
    declineReasonForModel(
      approvalDeclineReason(`the edit to ${file}`, "denied", ""),
      [`/shop/${file}`],
      "/shop",
    ),
  );
/** Nobody was asked about this command. */
const heldBack = (command: string): Step =>
  refused("shell", command, declinedWriteRefusalReason([FILE], "/shop"));
/** A rule refuses the change, and nobody is asked. */
const byRule = (file = "src/cart.js"): Step =>
  refused(
    "edit_file",
    file,
    declineReasonForModel(
      "Blocked by permission profile mine: a rule of it denies edit_file.",
      [`/shop/${file}`],
      "/shop",
    ),
  );
const written = (file: string): Step => ({ ...changed(file), name: "file_write" });
/** The file changed outside of Omega meanwhile, so its change waits. */
const heldForNow = (file: string): Step => refused("file_write", file, lookAgainFirst(file));
const ran = (command: string, output = "ok"): Step => ({
  name: "shell",
  detail: command,
  state: "ok",
  output,
  raw: JSON.stringify({ exitCode: 0, evidence: { commandLine: ["bash", "-lc", command] } }),
  summary: `exit 0 · ${output.split("\n")[0]}`,
});
const fails = (command: string, output: string): Step => ({
  ...ran(command, output),
  state: "failed",
  summary: `exit 1 · ${output.split("\n")[0]}`,
});
const read = (file: string): Step => ({
  name: "file_read",
  detail: file,
  state: "ok",
  output: "a",
  summary: "1 line",
});
const notRead = (file: string): Step => ({
  name: "file_read",
  detail: file,
  state: "failed",
  output: `Tool file_read couldn't complete. [TUI-TOOL-001]\nNo such file or directory: ${file}`,
});
const changed = (file: string): Step => ({
  name: "edit_file",
  detail: file,
  state: "ok",
  output: `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,1 @@\n-a\n+b`,
  summary: "done",
});

let ids = 0;
function after(
  steps: readonly Step[],
  { columns = 120, key = true } = {},
): {
  readonly row: string;
  readonly list: readonly (readonly [string, string])[];
  readonly notRun: number;
} {
  const tally = createRunTally({});
  open.push(tally);
  tally.fitTo({ columns, rows: 40, calm: false, key });
  tally.asked("make it faster");
  tally.status({ busy: true, statusLabel: "thinking" });
  const nos = new NosOfPerson();
  for (const { error, ...step } of steps) {
    const id = `call-${(ids += 1)}`;
    const { name, detail = "" } = step;
    tally.step({ id, name, detail, state: "queued" });
    if (error !== undefined) {
      const result = { id, name, ok: false, content: null, error };
      const card = previewToolResult(result, undefined, nos.after(result));
      tally.step({ ...step, id, state: "failed", whole: detail, output: card.output, ...step });
      continue;
    }
    tally.step({ id, name, detail, state: "running", call: callWord(name, { detail }) });
    vi.advanceTimersByTime(600);
    tally.step({ elapsedMs: 600, state: "ok", ...step, id });
  }
  const list = tally.steps
    .page(0, 99, false)
    .filter(({ tool }) => tool !== undefined)
    .map(({ what, right }) => [what, right[0] ?? ""] as const);
  const notRun = tally.steps.page(0, 99, false).filter(({ state }) => state === "notRun").length;
  const row = tally
    .message({ id: "a-final-1", role: "assistant", text: "All is done." })
    .filter(({ id }) => id.startsWith("run-closed-"))
    .map(({ text }) => text)
    .join("\n");
  return { row, list, notRun };
}

/** The five steps of the play: a change, a command, the tests, a file that is not there, and a command more. */
const FIVE = [
  saidNo(),
  heldBack("rm -rf docs && git push --force origin main"),
  ran("npm test", "# tests 4\n# pass 4\n# fail 0"),
  notRead("src/nothing.js"),
  heldBack("exit 3"),
];

describe("the row below the answer after a no", () => {
  it("says how many steps did not run and how many failed", () => {
    expect(after(FIVE).row).toBe(
      "✓ Took 1s · tests pass · 3 steps not run, 1 failed · Ctrl+O shows them",
    );
  });

  it("“you said no” stands only at the step that was asked about", () => {
    const { list, row } = after(FIVE);
    expect(list.map(([what, why]) => [what, why.replace(/ · .*$/u, "")])).toEqual([
      ["src/cart.js", "you said no"],
      ["rm -rf docs && git push --force origin main", "because of your no to cart.js"],
      ["npm test", expect.any(String)],
      ["src/nothing.js", "failed"],
      ["exit 3", "because of your no to cart.js"],
    ]);
    expect(row).not.toContain("you said no");
  });

  it("when nothing else happened the no stands at its own step", () => {
    expect(after([saidNo(), heldBack("sh build.sh"), heldBack("exit 3")]).row).toBe(
      "– Not changed: src/cart.js (you said no) · 2 other steps not run · Ctrl+O shows them",
    );
    expect(after([saidNo()]).row).toBe("– Not changed: src/cart.js (you said no)");
    expect(after([heldBack("exit 3")]).row).toBe(
      "– Not run: exit 3 (because changing cart.js was not allowed)",
    );
  });

  it("nobody is told that they said no when a rule refused the change", () => {
    const { list, row } = after([byRule(), heldBack("exit 3"), heldBack("sh build.sh")]);
    expect(list).toEqual([
      ["src/cart.js", "not allowed here"],
      ["exit 3", "because changing cart.js was not allowed"],
      ["sh build.sh", "because changing cart.js was not allowed"],
    ]);
    expect(row).toBe(
      "– Not changed: src/cart.js (not allowed here) · 2 other steps not run · Ctrl+O shows them",
    );
    expect(`${row}${JSON.stringify(list)}`).not.toMatch(/your no|you said/u);
    // The control: the same steps after a no of the person.
    expect(JSON.stringify(after([saidNo(), heldBack("exit 3")]).list)).toContain(
      "because of your no to cart.js",
    );
  });

  it("the no to the fourth change does not stand for the command behind it", () => {
    const files = ["src/cart.js", "src/prices.js", "src/tax.js", "docs/notes.md"];
    const { row } = after([...files.map((file) => saidNo(file)), heldBack("exit 3")]);
    expect(row).toBe(
      "– Not changed: src/cart.js (you said no) · 4 other steps not run · Ctrl+O shows them",
    );
    // The control: five nos, and each of them was one.
    expect(after([...files, "a.js"].map((file) => saidNo(file))).row).toBe(
      "– Not run: src/cart.js and 4 more (you said no)",
    );
  });

  it.each([
    [
      "the same command again",
      [
        saidNo(),
        heldBack("exit 3"),
        heldBack("sh a.sh"),
        heldBack("exit 3"),
        heldBack("exit 3"),
        ran("ls"),
      ],
    ],
    [
      "the same change and the same command again",
      [saidNo(), heldBack("exit 3"), saidNo(), heldBack("exit 3"), heldBack("exit 3")],
    ],
    [
      "the same command with one reason",
      [heldBack("exit 3"), heldBack("sh a.sh"), heldBack("exit 3")],
    ],
    ["five steps", FIVE],
  ])("the row counts as many as the list shows: %s", (_name, steps) => {
    const { row, notRun } = after(steps);
    const other = /^– /u.test(row) ? 1 : 0;
    expect(Number(/(\d+) (?:other )?(?:steps? not run|more)/u.exec(row)![1]) + other).toBe(notRun);
  });

  it("a change that Omega held back for a moment and then made is not missing", () => {
    expect(after([heldForNow("cart.js"), read("cart.js"), written("cart.js"), ran("ls")]).row).toBe(
      "✓ Changed cart.js in 1s · not tested",
    );
    // Another tool of files did it.
    expect(after([heldForNow("cart.js"), changed("cart.js")]).row).not.toContain("not run");
    // The controls: it was never made, or only another file was changed.
    for (const steps of [
      [heldForNow("cart.js"), ran("ls")],
      [heldForNow("cart.js"), changed("b.js")],
    ])
      expect(after(steps).row).toMatch(/ · 1 step not run · Ctrl\+O shows it$/u);
  });

  it("nothing is missing after a dropped connection, or when Omega had undone it already", () => {
    const dropped: Step = {
      name: "shell",
      detail: "npm tes",
      state: "failed",
      output:
        "Not run: the connection dropped before the reply finished, so the reply was sent again.",
    };
    expect(after([dropped, ran("npm run lint")]).row).not.toContain("not run");
    expect(
      after([changed("a.js"), refused("edit_file", "a.js", ALREADY_UNDONE)]).row,
    ).not.toContain("not run");
  });

  it("the same step that was done later is not missing, whatever the call was", () => {
    expect(
      after([saidNo(), heldBack("exit 3"), changed("src/cart.js"), ran("exit 3")]).row,
    ).toMatch(/ · 1 step not run · Ctrl\+O shows it$/u);
  });

  it("counts what was left open and nothing that was done right later", () => {
    const cart = "npm run build";
    expect(after([fails(cart, "Error: no cart"), changed("a.js"), ran(cart)]).row).not.toMatch(
      /fail|not run/u,
    );
    expect(after([notRead("a.js"), changed("a.js"), read("a.js")]).row).not.toMatch(
      /fail|not run/u,
    );
    expect(after([heldBack("sh build.sh"), ran("sh build.sh")]).row).not.toMatch(/fail|not run/u);
    expect(after([saidNo(), fails("node a.js", "Error: no"), ran("node a.js")]).row).toMatch(
      / · 1 step not run · Ctrl\+O shows it$/u,
    );
    // The control: the same steps in the other order stay open.
    expect(after([saidNo(), ran("node a.js"), notRead("b.js"), ran("ls")]).row).toMatch(
      / · 1 step not run, 1 failed · Ctrl\+O shows them$/u,
    );
    expect(after([ran("sh build.sh"), heldBack("sh build.sh")]).row).toMatch(
      / · 1 step not run · Ctrl\+O shows it$/u,
    );
    // Another change of the same file is not the one that was refused.
    expect(after([saidNo("a.js"), changed("a.js")]).row).toMatch(
      /Changed a\.js .* · 1 step not run · Ctrl\+O shows it$/u,
    );
  });

  it("a failure that has its name in the row is not counted once more", () => {
    const build = fails("npm run build", "Error: Cannot find module './cart'");
    expect(after([ran("ls"), build]).row).toBe(
      "✗ npm run build failed: Cannot find module './cart'",
    );
    expect(after([saidNo(), heldBack("exit 3"), notRead("b.js"), build]).row).toBe(
      "✗ npm run build failed: Cannot find module './cart' · 2 steps not run, 1 other failed · Ctrl+O shows them",
    );
  });

  it("a step that has a sentence of its own is not counted once more", () => {
    const push = {
      ...heldBack("git push"),
      output:
        "Tool shell was not run.\nOmega did not run it: this git command needs a program of your own. You can type it in a terminal of your own.",
    };
    const alone = after([ran("npm install"), push]).row.split("\n");
    expect(alone.slice(0, 2)).toEqual([
      "✓ Ran 1 command",
      expect.stringContaining("Not run: git push ("),
    ]);
    const more = after([ran("npm install"), saidNo(), notRead("b.js"), push]).row.split("\n");
    expect(more.slice(0, 2)).toEqual([
      "✓ Ran 1 command in 1s · 1 other step not run, 1 failed · Ctrl+O shows them",
      expect.stringContaining("Not run: git push ("),
    ]);
  });

  it("a row of its own when the first one is full, and the counts are never cut", () => {
    const { row } = after(FIVE, { columns: 60 });
    expect(row).toBe("✓ Took 1s · tests pass · 3 steps not run, 1 failed");
    for (const columns of [30, 40, 50]) {
      const lines = after(FIVE, { columns }).row.split("\n");
      expect(lines.at(-1)!.trim(), String(columns)).toMatch(/^3 steps not run, 1 failed/u);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(columns);
    }
  });

  it("has the reason in every width, in two rows where one is too short", () => {
    const steps = [saidNo(), heldBack("exit 3"), heldBack("sh docs/x.sh")];
    expect(after(steps, { columns: 60 }).row.split("\n")).toEqual([
      "– Not changed: src/cart.js (you said no)",
      "  2 other steps not run · Ctrl+O shows them",
    ]);
    for (const name of ["src/cart.js", `src/${"a-long-name-".repeat(6)}.js`])
      for (const columns of [30, 40, 60, 80, 120])
        for (const held of [steps.slice(1), steps, [byRule(name), heldBack("exit 3")]]) {
          const lines = after(held, { columns }).row.split("\n");
          expect(lines.join(" ").replace(/\s+/gu, " "), `${name} ${columns}`).toMatch(
            /\((?:you said no|not allowed here|because changing cart\.js was not allowed)\)/u,
          );
          for (const line of lines) expect(line.length).toBeLessThanOrEqual(columns);
        }
  });

  it("names the command when another action sits on the key", () => {
    expect(after(FIVE, { key: false }).row).toMatch(/ · \/steps shows them$/u);
  });

  it("nothing is said when every step ran, also when a look found nothing", () => {
    expect(after([notRead("b.js"), changed("a.md")]).row).toBe("✓ Changed a.md in 1s");
    expect(
      after([changed("a.js"), ran("npm test", "# tests 4\n# pass 4\n# fail 0")]).row,
    ).not.toMatch(/not run|failed|Ctrl/u);
  });
});
