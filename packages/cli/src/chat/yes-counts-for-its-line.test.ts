/** An answer for the chat that a card offers counts when the very same line comes again, also for a script of a project further down. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-yes-counts-")));
  for (const place of [".", "shop", "pkg", "src", "node_modules/a"]) {
    mkdirSync(path.join(root, place), { recursive: true });
    writeFileSync(path.join(root, place, "test.js"), "");
    writeFileSync(path.join(root, place, "other.js"), "");
    if (place !== "src")
      writeFileSync(
        path.join(root, place, "package.json"),
        '{"name":"a","scripts":{"test":"node test.js"}}',
      );
  }
  mkdirSync(path.join(root, "shop/.git"));
  for (const place of [".", "shop", "pkg"]) {
    writeFileSync(path.join(root, place, "Makefile"), "test:\n\techo 1\nall:\n\techo 1\n");
    writeFileSync(path.join(root, place, "run.sh"), "echo 1\n", { mode: 0o700 });
    writeFileSync(path.join(root, place, "a.py"), "print(1)\n");
    writeFileSync(path.join(root, place, "test_a.py"), "");
  }
  for (const tool of ["vitest", "eslint", "tsc", "prettier"]) {
    mkdirSync(path.join(root, "node_modules/.bin"), { recursive: true });
    writeFileSync(path.join(root, "node_modules/.bin", tool), "", { mode: 0o700 });
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function chat(trusted: boolean) {
  const answers = new SessionToolApprovals();
  answers.facts.noteTurn();
  const cards: ChatConfirmRequest[] = [];
  const gate = makeChatApproveTool(
    {
      stdout: { write: () => true },
      env: {},
      sessionToolApprovals: answers,
      confirm: async (card: ChatConfirmRequest) => {
        cards.push(card);
        void card.onApprovalScope?.("session");
        return true;
      },
    },
    true,
    new LocalSandbox({ mode: "local", root, inheritEnv: false }),
    false,
    () => [],
    undefined,
    true,
    () => "default",
    () => [],
    () => trusted,
  );
  let calls = 0;
  /** The card that comes for the line, if one does. */
  return async (command: string): Promise<ChatConfirmRequest | undefined> => {
    const before = cards.length;
    const id = `c${(calls += 1)}`;
    await gate(
      asBuiltInCall({
        id,
        callId: id,
        toolName: "shell",
        arguments: { command },
        reason: "asks",
      } as unknown as ToolApprovalRequest),
    );
    return cards.length > before ? cards.at(-1) : undefined;
  };
}

const LINES = [
  "node shop/test.js",
  "node pkg/test.js",
  "node src/test.js",
  "node test.js",
  "node node_modules/a/test.js",
  "node shop/test.js && node pkg/test.js",
  "node test.js shop/other.js && node test.js pkg/other.js",
  "npm test",
  "npm test shop/test.js",
  "cd shop && npm test",
  "npm --prefix shop test",
];
/** Lines of every kind. Not each gets an answer for the chat; where one stands on the card, it has to hold. */
const KINDS =
  `node -e 1|node --test|node --test shop|node --test shop/test.js|python3 shop/a.py|python3 -m pytest shop|pytest|pytest shop|pytest shop/test_a.py pkg
./run.sh|./shop/run.sh|sh shop/run.sh|bash run.sh|make|make test|make -C shop test|cd shop && make test|npm run test|npm test pkg shop
npm test -w pkg|npm --prefix pkg test|pnpm test|pnpm --filter a test|yarn test|npx vitest run|npx vitest run shop|npx eslint shop|npx tsc -p shop
npx prettier --write shop|npm install|npm ci|cargo test|cargo test --manifest-path shop/Cargo.toml|go test ./...|go test ./shop|tsc -p shop
git status|git add .|git add shop|git add shop/test.js|git commit -m a|git -C shop status|git -C shop commit -m a|git push|git diff shop/test.js|gh pr list
mkdir new|mkdir shop/new|touch shop/new.js|cp test.js shop/b.js|mv other.js shop/c.js|sed -i s/a/b/ shop/test.js|rm shop/other.js|echo 1 > shop/d.js|echo 1 > e.js
curl http://localhost:3000|curl http://localhost:3000/a > shop/f|docker ps|ls shop|cat shop/test.js && npm test|npm test > shop/out.txt|npm test && node shop/test.js
node shop/test.js > out.txt|node node_modules/a/test.js && npm test|cd shop && node test.js|cd shop && node ../pkg/test.js|cd shop && git add test.js`
    .split(/[|\n]/u)
    .map((line) => line.trim());

describe("an answer for the chat on a card", () => {
  describe.each(["the home folder", "a folder", "a project with git"])(
    "of every kind in %s",
    (kind) => {
      it.each([true, false])(
        "holds when it is offered, folder trusted: %s",
        { timeout: 120_000 },
        async (trusted) => {
          if (kind === "the home folder") {
            vi.stubEnv("HOME", root);
            vi.stubEnv("USERPROFILE", root);
          }
          if (kind === "a project with git") {
            execFileSync("git", ["init", "-q"], { cwd: root });
            execFileSync("git", ["add", "package.json", "test.js"], { cwd: root });
          }
          const broken: string[] = [];
          for (const line of KINDS) {
            const comes = chat(trusted);
            let given: string | undefined;
            for (let round = 1; round <= 4; round += 1) {
              const card = await comes(line);
              if (given !== undefined && card !== undefined) {
                broken.push(`${line}: "${given}"`);
                break;
              }
              given ??= card?.yes?.again;
            }
          }
          expect(broken).toEqual([]);
        },
      );
    },
  );

  describe.each(["the home folder", "a folder", "a project with git"])("in %s", (kind) => {
    it.each(LINES)("counts for the same line: %s", async (line) => {
      if (kind === "the home folder") {
        vi.stubEnv("HOME", root);
        vi.stubEnv("USERPROFILE", root);
      }
      if (kind === "a project with git") {
        execFileSync("git", ["init", "-q"], { cwd: root });
        execFileSync("git", ["add", "package.json", "test.js"], { cwd: root });
      }
      const comes = chat(false);
      let given: string | undefined;
      for (let round = 1; round <= 4; round += 1) {
        const card = await comes(line);
        if (given !== undefined) expect(card, `${line} after "${given}"`).toBeUndefined();
        else given = card?.yes?.again;
      }
      expect(given).toBeDefined();
    });
  });

  it("covers only the files it was given for in another project", async () => {
    vi.stubEnv("HOME", root);
    vi.stubEnv("USERPROFILE", root);
    const comes = chat(false);
    expect((await comes("node shop/test.js"))?.yes?.again).toContain('"node shop/test.js"');
    expect(await comes("node shop/test.js")).toBeUndefined();
    expect(await comes("node shop/other.js")).toBeDefined();
    expect(await comes("node pkg/test.js")).toBeDefined();
    expect(await comes("node shop/test.js pkg/other.js")).toBeDefined();
    expect(await comes("cd shop && node test.js")).toBeDefined();
    expect(await comes("node shop/test.js && git push")).toBeDefined();
  });

  it("keeps the files of the answers before it", async () => {
    const comes = chat(false);
    for (const line of ["node test.js shop/other.js", "node test.js pkg/other.js"])
      expect((await comes(line))?.yes?.again, line).toBeDefined();
    for (const line of ["node test.js shop/other.js", "node test.js pkg/other.js"])
      expect(await comes(line), line).toBeUndefined();
    expect(await comes("node test.js shop/test.js")).toBeDefined();
  });

  it("keeps no file of another project for a chat that is opened again", () => {
    const answers = new SessionToolApprovals();
    const standing = { trustedFolder: true, fenced: true } as never;
    const yes = { name: "npm test", place: root, ranIn: root, print: "a" };
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "package.json"], { cwd: root });
    const who = ["-c", "user.name=a", "-c", "user.email=a@a.test"];
    execFileSync("git", [...who, "commit", "-qm", "a"], { cwd: root });
    answers.familiesOnCard([{ ...yes, also: [path.join(root, "shop/test.js")] }], standing)();
    expect(answers.kept.families.map(({ answer }) => answer)).toEqual([yes]);
  });

  it("offers no answer for a script of a package", async () => {
    const comes = chat(false);
    const card = await comes("node node_modules/a/test.js");
    expect(card).toBeDefined();
    expect(card?.yes?.again).toBeUndefined();
  });
});
