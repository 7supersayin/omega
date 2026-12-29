import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonObject, JsonValue } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCompletionFileCheck } from "../completion-contract-surface.js";
import { fileCheckLines } from "./file-check-lines.js";

const disk = vi.hoisted(() => ({ looks: 0 }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const statSync = ((...args: Parameters<typeof fs.statSync>) => {
    disk.looks += 1;
    return fs.statSync(...args);
  }) as typeof fs.statSync;
  return { ...fs, statSync, default: { ...fs, statSync } };
});

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-file-check-"));
  mkdirSync(path.join(home, "shop", "src"), { recursive: true });
  writeFileSync(path.join(home, "shop", "src", "price.js"), "exports.line = 1;\n");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const lines = (
  unchecked: readonly string[],
  calls: readonly {
    readonly name: string;
    readonly arguments: JsonObject;
    readonly content: JsonValue;
  }[] = [],
  written: readonly string[] = [],
): readonly string[] => {
  const metadata = {
    completionContract: {
      missingOutputs: [],
      missingClaimedFiles: [],
      uncheckedPaths: [...unchecked],
    },
  };
  const check = chatCompletionFileCheck({ metadata, toolResults: [] }, home, written);
  return fileCheckLines(check!, home, {
    calls: calls.map((call, index) => ({
      id: `c${index}`,
      name: call.name,
      arguments: call.arguments,
    })),
    results: calls.map(({ name, content }, index) => ({
      id: `c${index}`,
      name,
      ok: true,
      content,
    })),
  });
};
const shell = (command: string, exitCode = 0) => ({
  name: "shell",
  arguments: { command },
  content: { exitCode },
});

describe("what the chat says of the files that an answer names", () => {
  it("says nothing of a file that a command has just worked on in another folder", () => {
    expect(
      lines(["src/price.js"], [shell("cd shop && sed -i 's|a|b|' src/price.js && npm test")]),
    ).toEqual([]);
    expect(lines(["src/price.js"], [shell("cat shop/src/price.js")])).toEqual([]);
  });

  it("names a file that was written once, and by its real path", () => {
    expect(lines(["src/price.js"], [], ["shop/src/price.js"])).toEqual([
      `Files written and checked: ${path.join(home, "shop/src/price.js")}`,
    ]);
  });

  it("looks at the newest call first, and at what is written into a file not at all", () => {
    const old = Array.from({ length: 30 }, (_, i) =>
      shell(`echo ${Array.from({ length: 40 }, (_, k) => `old${i}x${k}`).join(" ")}`),
    );
    const work = "cd shop && sed -i 's|a|b|' src/price.js";
    expect(lines(["src/price.js"], [...old, shell(work)])).toEqual([]);
    const text = Array.from({ length: 900 }, (_, i) => `line${i}`).join("\n");
    expect(
      lines(["src/price.js"], [shell(work), shell(`cat > notes.md <<'EOF'\n${text}\nEOF`)]),
    ).toEqual([]);
  });

  it("looks at the disk only so often, however long the commands are, and warns behind that", () => {
    const words = (name: string): string =>
      Array.from({ length: 20_000 }, (_, i) => `${name}${i}`).join(" ");
    const calls = Array.from({ length: 200 }, (_, i) =>
      shell(`cd shop && echo ${words(`c${i}x`)}`),
    );
    disk.looks = 0;
    expect(lines(["src/new.js", "src/other.js"], calls)).toEqual([
      "File check could not complete: src/new.js, src/other.js",
    ]);
    expect(disk.looks).toBeGreaterThan(0);
    // A few for the names themselves, and at most 200 below the folders that the calls name.
    expect(disk.looks).toBeLessThanOrEqual(210);
    // What stands behind the first 500 words is not read any more: then nobody knows, and the warning stays.
    expect(
      lines(["src/price.js"], [shell(`echo ${words("w")} && cat shop/src/price.js`)]),
    ).toHaveLength(1);
  });

  it("stands a call whose arguments nobody kept", () => {
    const check = chatCompletionFileCheck(
      {
        metadata: {
          completionContract: {
            missingOutputs: [],
            missingClaimedFiles: [],
            uncheckedPaths: ["src/new.js"],
          },
        },
        toolResults: [],
      },
      home,
    );
    const results = [{ id: "c", name: "shell", ok: true, content: { exitCode: 0 } }];
    expect(fileCheckLines(check!, home, { calls: [{ id: "c" }], results })).toEqual([
      "File check could not complete: src/new.js",
    ]);
  });

  it.each([
    "ls shop/src/new.js 2>/dev/null || true",
    "cd shop && test ! -f src/new.js",
    "cd shop && touch src/new.js && rm src/new.js",
    "cd shop && (false && echo x > src/new.js; true)",
  ])("still warns of a file that a command only named and that is not there: %s", (command) => {
    expect(lines(["src/new.js"], [shell(command)])).toEqual([
      "File check could not complete: src/new.js",
    ]);
  });

  it("still tells of a name that nothing in this turn worked on, without a folder nobody knows", () => {
    expect(lines(["src/price.js"])).toEqual(["File check could not complete: src/price.js"]);
    expect(lines(["src/price.js"], [shell("cd ~/shop && cat src/price.js", 1)])).toEqual([
      "File check could not complete: src/price.js",
    ]);
    expect(lines(["src/price.js"], [shell("cat old-src/price.js.txt")])).toHaveLength(1);
  });
});
