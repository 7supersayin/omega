/** Loops that go into many folders: which of them are checked to the end, and what that costs. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DockerSandbox, LocalSandbox } from "./sandbox.js";
import { guardShellCommand } from "./shell-line-guard.js";

let root: string;
const packages = (count: number): string[] =>
  Array.from({ length: count }, (_, i) => `packages/p${i}`);

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-many-folders-")));
  for (const folder of ["keys", "docs", "real", "real/deep", ...packages(20)])
    mkdirSync(path.join(root, folder), { recursive: true });
  writeFileSync(path.join(root, "keys/k"), "test\n");
  symlinkSync(path.join(root, "real"), path.join(root, "link"), "junction");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function answer(line: string, forbiddenPaths = ["keys/k"]): Promise<string> {
  const antiLeak = { forbiddenPaths, forbiddenNames: [".env"] };
  const sandbox = new LocalSandbox({ mode: "local", root, antiLeak });
  const said = await sandbox.inspectCommand({ command: "bash", args: ["-c", line] });
  return said.refusal ?? (said.unresolved.length > 0 ? "asked" : "clean");
}

const forms: Readonly<Record<string, (names: readonly string[]) => string>> = {
  "a command in brackets": (names) => `for d in ${names.join(" ")}; do (cd $d && ls); done`,
  "a program in brackets": (names) => `for d in ${names.join(" ")}; do (cd $d && npm test); done`,
  "there and back": (names) => `for d in ${names.join(" ")}; do cd $d; npm test; cd ../..; done`,
  "single commands": (names) => names.map((d) => `(cd ${d} && npm test)`).join("; "),
};

describe("a line that goes into many folders", () => {
  it.each(Object.entries(forms))("is checked to its end: %s", async (_name, form) => {
    for (const count of [3, 11, 14, 20]) {
      expect(await answer(form(packages(count))), `${count}`).toBe("clean");
      expect(await answer(`${form(packages(count))}; cat keys/k`), `${count}`).toContain("keys/k");
    }
  });

  it.each(Object.entries(forms))("costs in proportion: %s", async (_name, form) => {
    const compared = async (count: number): Promise<number> => {
      let calls = 0;
      await guardShellCommand(["bash", "-c", form(packages(count))], {
        root,
        cwd: root,
        env: {},
        denylist: [],
        deniedProgram: () => false,
        protectedTargets: [{ path: path.join(root, "keys/k"), matched: "keys/k" }],
        protectedPathOf: async () => {
          calls += 1;
          return undefined;
        },
      });
      return calls;
    };
    expect(await compared(10)).toBeLessThan(12 * (await compared(5)));
  });

  it.each([
    ["one after the other", "./make; cd new; cd src; cd app; cat ../../../keys/k"],
    ["and back in steps", "./make; cd new; cd src; cd ..; cd ..; cd keys; cat k"],
    ["after others", "cd x; cd y; cd z; cd ../../..; cd new; cd src; cat ../../keys/k"],
    ["with a pattern", "./make; cd new; cd src; cat ../../ke*/k"],
  ])("is refused for a protected file, from folders not there yet: %s", async (_name, line) => {
    expect(await answer(line)).toContain("keys/k");
  });

  it("is refused for a file protected in a folder that is not there yet", async () => {
    const line = "cd x; cd y; cd ../../new; cd src; cat value";
    expect(await answer(line, ["keys/k", "new/src/value"])).toContain("new/src/value");
  });

  it.each([
    [
      "one by one",
      "mkdir -p q real/a real/new; cd q; cd ../real/a; cd ../../real/new; echo x > value",
    ],
    ["side by side", "mkdir -p q real/a real/new; cd q; cd ../real/a; cd ../new; touch value"],
    [
      "in a loop",
      "for d in a new; do mkdir -p q real/$d; cd q; cd ../real/$d; echo x > value; cd ../..; done",
    ],
    [
      "through the link",
      "mkdir -p q real/a real/new; cd q; cd ../link/a; cd ../new; echo x > value",
    ],
  ])("is refused for a file protected through a link, %s", async (_name, line) => {
    for (const listed of ["link/new/value", "real/new/value"])
      expect(await answer(line, [listed]), listed).toContain(`${listed}`);
  });
});

describe("a loop runs its body again, and a function runs where it is called", () => {
  const sandboxes = {
    local: LocalSandbox,
    docker: DockerSandbox,
  };
  const inspect = async (kind: keyof typeof sandboxes, line: string) => {
    const antiLeak = { forbiddenPaths: ["keys/k"], forbiddenNames: [".env"] };
    const sandbox =
      kind === "local"
        ? new LocalSandbox({ mode: "local", root, antiLeak })
        : new DockerSandbox({
            mode: "docker",
            root,
            dockerExecutable: path.join(root, "no-docker"), // nothing is run
            antiLeak,
          });
    return sandbox.inspectCommand({ command: "bash", args: ["-c", line] });
  };
  const both = Object.keys(sandboxes) as (keyof typeof sandboxes)[];

  it.each([
    "for i in 1 2; do cat k; cd keys; done",
    "while true; do cat k; cd keys; done",
    "until false; do cat k; cd keys; done",
    "for i in 1 2; do cat k; for j in 1 2; do cd keys; done; done",
    "for i in 1 2 3; do cat ../keys/k; cd docs; done",
    "for i in 1 2 3; do cat ../../keys/k; cd real; cd deep; done",
    "for i in 1 2; do if [ -f x ]; then cd keys; else cat k; fi; done",
    "for i in 1 2; do case $i in 1) cat k;; *) cd keys;; esac; done",
    "for i in 1 2; do cat k; cd keys && continue; cd ..; done",
    "for i in 1 2; do cat k; pushd keys; done",
    "cd keys; for i in 1 2; do cat k; cd ..; cd docs; cd -; done",
    "for i in 1 2; do head < k; cd keys; done",
    "for i in 1 2; do cat ?; cd keys; done",
    "for i in 1 2; do echo $(cat k); cd keys; done",
    "for i in 1 2; do sort -o k k; cd keys; done",
    "bash -c 'for i in 1 2; do cat k; cd keys; done'",
    "f() { cat k; }; cd keys; f",
    "function f { cat k; }; cd keys; f",
    "function f() { cat k; }; cd keys; f",
    "f() ( cat k ); cd keys; f",
    "f() { cat ../keys/k; }; cd docs; f",
    "g() { f; }; f() { cat k; }; cd keys; g",
    "f() { cat k; cd keys; f; }; f",
    "if true; then f() { cat k; }; fi; cd keys; f",
    "f() { cat k; }; cd docs; f; cd ../keys; f",
    "f() { cat k; }; for i in 1 2; do f; cd keys; done",
    "f() { cat k; }; (cd keys; f)",
    "f() { cat k; }; x=$(cd keys; f)",
  ])("is refused for a protected file: %s", async (line) => {
    for (const kind of both)
      expect((await inspect(kind, line)).refusal, kind).toContain("protected path: keys/k");
  });

  it.each([
    'for i in 1 2; do cat k; cd "$SOMEWHERE"; done',
    'f() { cat k; }; cd "$SOMEWHERE"; f',
    "for i in 1 2; do cat k; CDPATH=/x; cd docs; done",
  ])("is asked about where the place of the shell is not known: %s", async (line) => {
    for (const kind of both) {
      const { refusal, unresolved } = await inspect(kind, line);
      expect(refusal, kind).toBeUndefined();
      expect(
        unresolved.map(({ detail }) => detail),
        kind,
      ).toContain("a relative path after a cd the guard cannot follow");
    }
  });

  it("is asked about when the shell may stand in more places than are followed", async () => {
    const calls = Array.from({ length: 60 }, (_, i) => `f${i}() { f${i + 1}; }`);
    const { refusal, unresolved } = await inspect(
      "local",
      `${calls.join("; ")}; f60() { cat a; }; cd docs; f0`,
    );
    expect(refusal).toBeUndefined();
    expect(unresolved.map(({ detail }) => detail)).toContain(
      "more directories than the guard follows in the rounds of a loop or the calls of a function",
    );
  });

  it.each([
    "for i in 1 2; do ls; done; cat k",
    "for d in docs real; do cd $d; cat README.md; cd ..; done; cat README.md",
    'for d in */; do cd "$d" || continue; git status; cd -; done',
    'for d in *; do cd "$d" && git status && cd ..; done',
    'for d in */; do (cd "$d" && git pull); done',
    "build() { mkdir -p build; cd build; cmake ..; make; cd -; }; build; build",
    "until make; do mkdir -p tmp; cd tmp; ls; cd -; done",
    "while true; do mkdir -p out; cd out; ls; break; done; cat k",
    "retry() { for i in 1 2 3; do npm ci && return; sleep 2; done; }; retry; cat k",
    "run() { npm test; }; cd docs; run; cd ../real; run; cd ..; cat README.md",
    "case x in a) cd docs;; b) cd real;; esac; ls",
  ])("needs no question that it did not need before: %s", async (line) => {
    for (const kind of both) expect(await inspect(kind, line), kind).toEqual({ unresolved: [] });
  });

  it.each([
    ["a list that may stop", "cd $d && npm test && cd ../.."],
    ["one that skips", "cd $d || continue; rm -rf dist; npm run build; cd ../.."],
  ])("follows many folders with %s in bounded time", async (_name, body) => {
    const line = `for d in ${packages(20).join(" ")}; do ${body}; done; cat README.md`;
    expect(await inspect("local", line)).toEqual({ unresolved: [] });
  });
});
