import { describe, expect, it } from "vitest";
import type { ChatCommandIo } from "./chat/types.js";
import { dressedOutput, dressedRow, shellVoice } from "./say.js";

const plain = (columns: number): ChatCommandIo => ({
  color: false,
  stdout: { write: () => true, isTTY: false, columns },
});
const bright: ChatCommandIo = {
  color: true,
  env: { COLORTERM: "truecolor", COLORFGBG: "15;0" },
  stdout: { write: () => true, isTTY: true, columns: 100 },
};
const ROWS = [
  ["Model", "none connected", "omega setup"],
  ["Browser", "no Chrome, so Omega cannot look at pages", "npx -y playwright install chromium"],
] as const;

describe("what a command writes into the shell", () => {
  it("begins with the star and the result, and the rows stand in columns", () => {
    const say = shellVoice(plain(100));
    expect(say.first("1 thing to do", "waits") + say.table(ROWS)).toBe(
      "◆ 1 thing to do\n" +
        "    Model     none connected                             omega setup\n" +
        "    Browser   no Chrome, so Omega cannot look at pages   npx -y playwright install chromium\n",
    );
  });

  it("puts the commands under the words where a row would be too long, and cuts nothing", () => {
    const table = shellVoice(plain(60)).table(ROWS);
    expect(table).toBe(
      "    Model     none connected\n" +
        "              omega setup\n" +
        "    Browser   no Chrome, so Omega cannot look at pages\n" +
        "              npx -y playwright install chromium\n",
    );
    expect(
      Math.max(
        ...shellVoice(plain(40))
          .table(ROWS)
          .split("\n")
          .map((row) => row.length),
      ),
    ).toBeLessThanOrEqual(48);
  });

  it("says the same words with and without colours", () => {
    const [grey, coloured] = [shellVoice(plain(100)), shellVoice(bright)];
    const bare = (text: string): string => text.replace(/\x1b\[[0-9;]*m/gu, "");
    for (const part of [
      (say: ReturnType<typeof shellVoice>) =>
        say.first("Everything works.", "good", "ChatGPT is connected."),
      (say: ReturnType<typeof shellVoice>) => say.head("You may want"),
      (say: ReturnType<typeof shellVoice>) =>
        say.last("Every check: omega doctor --verbose", ["omega doctor --verbose"]),
    ]) {
      expect(bare(part(coloured))).toBe(part(grey));
      expect(part(coloured)).toContain("\x1b[");
      expect(part(grey)).not.toContain("\x1b[");
    }
  });
});

describe("a command that writes its own rows", () => {
  it("gets the star in place of its name, and keeps every word", () => {
    const io: ChatCommandIo = { color: false };
    expect(dressedRow("omega update — ✓ already up to date (omega 1.15.0).", io)).toBe(
      "◆ Already up to date (omega 1.15.0).",
    );
    expect(dressedRow("  ✗ not updated: no room.", io)).toBe("  ✗ not updated: no room.");
    expect(dressedRow("  `omega update rollback --yes` puts 1.14.2 back.", io)).toBe(
      "  omega update rollback --yes puts 1.14.2 back.",
    );
  });

  it("is written as it is into a pipe and as JSON", () => {
    const written: string[] = [];
    const stream = (isTTY: boolean) => ({ isTTY, write: (text: string) => written.push(text) > 0 });
    for (const [out, args] of [
      [stream(false), []],
      [stream(true), ["--json"]],
      [stream(true), ["--background"]],
    ] as const)
      dressedOutput(out, args).write("omega update — up to date (1).\n");
    expect(new Set(written)).toEqual(new Set(["omega update — up to date (1).\n"]));
    dressedOutput(stream(true), []).write("omega update — up to date (1).\n");
    expect(written.at(-1)).toContain("◆");
  });
});
