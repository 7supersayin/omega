/** A command of the person that printed very much: the chat and the model get its ends, and nothing looks at each of its words. */
import type { LocalSandbox } from "@omega/core";
import { expect, it } from "vitest";
import { handleQuickShell } from "./input-workflow.js";
import { SettledLaneResults } from "./settled-lane-results.js";
import type { OutputEnds } from "./tui/whole-output.js";

const rows = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, n) => `row ${from + n}`);

async function run(stdout: string, ends?: OutputEnds) {
  const results = new SettledLaneResults();
  let out = "";
  await handleQuickShell({
    command: "npm test",
    sandbox: {
      run: async () => ({ exitCode: 1, stdout, stderr: "", timedOut: false }),
    } as unknown as LocalSandbox,
    io: { stdout: { write: (text: string) => ((out += text), true) } } as never,
    json: false,
    escalation: () => undefined,
    confirm: async () => true,
    endsOf: async () => ends,
    onPrinted: (line, printed, long) => results.typed(line, printed, "s", "here", false, long),
  });
  return { out, model: results.forModel("s")! };
}

it("writes the ends of a long output, and tells the model how much is missing", async () => {
  const ends = {
    top: rows(1, 400),
    end: rows(90_001, 91_000),
    lines: 89_600,
    chars: 850_000,
    all: 91_000,
    gap: "… more",
  };
  const { out, model } = await run("not looked at", ends);
  expect(out).toContain("  │ row 1\n");
  expect(out).toContain("  │ row 400\n  │ … more\n  │ row 90001\n");
  expect(out).toContain("  │ row 91000\n  │ ↳ exit 1\n");
  expect(out).not.toContain("not looked at");
  const printed = model.slice(model.indexOf("$ npm test\n") + 11);
  const [start, end] = printed.split(/\n… \d+ characters left out …\n/u);
  expect(start).toBe(rows(1, 400).join("\n").slice(0, 2_000));
  expect(end).toMatch(/row 91000\nexit 1\n/u);
  const left = Number(/… (\d+) characters left out …/u.exec(printed)![1]);
  const shown =
    rows(1, 400).join("\n").length + `${rows(90_001, 91_000).join("\n")}\nexit 1`.length;
  expect(left).toBe(850_000 + shown - 8_000);
});

it("writes a short output whole", async () => {
  const { out, model } = await run("one\ntwo\n");
  expect(out).toContain("  │ one\n  │ two\n  │ ↳ exit 1\n");
  expect(model).toContain("$ npm test\none\ntwo\nexit 1");
});
