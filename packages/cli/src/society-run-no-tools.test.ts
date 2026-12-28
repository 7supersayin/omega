/**
 * `omega society run` on the `fixed` and `tree` routes gives its members no tools. A file that the goal names goes
 * along with the goal, up to the size the chat takes of a file named with `@`, with the keys in it masked, and one line
 * on stderr says so. A goal that needs a folder, a longer file or a protected one is never reported as done there:
 * stderr says so before the first model call, the answer says it below the members' text and names `--route elastic`,
 * and the run exits 1. It is judged by the goal and the disk, so what the scripted model writes makes no difference.
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelProvider, ModelRequest, ModelResponse } from "@omega/core";
import { societyCommand, type SocietyCommandIo } from "./society-command.js";
import type { SocietyModelResolution } from "./society-run-command.js";
import { goalWithItsFiles, withoutItsFiles } from "./society/no-tools-route.js";

const TEXT = "export const limitPerMinute = 40;\nexport const burst = 5;\n";
const KEY = ["sk", "live", "51HxT9aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"].join("_");
const linesOf = (count: number): string =>
  Array.from({ length: count }, (_, at) => `line ${at}`).join("\n");
const FILES: Readonly<Record<string, string>> = {
  "src/limits.ts": TEXT,
  "a.md": "The notes of a.md, one line long.\n",
  "b.md": "The notes of b.md, one line long.\n",
  "empty.txt": "",
  "pay.txt": `PAY_KEY=${KEY}\nmode=test\n`,
  ".env": "SHOP=protected-value\n",
  id_rsa: "protected-value\n",
  "deploy.pem": "protected-value\n",
  "as-long-as-allowed.txt": `${linesOf(400)}\n`,
  "too-long.txt": `${linesOf(401)}\n`,
  "wide-1.txt": "w".repeat(60_000),
  "wide-2.txt": "v".repeat(60_000),
  "picture.png": "\u0089PNG\u0000\u0000",
};

let top: string;
let workspace: string;
beforeAll(async () => {
  top = await mkdtemp(path.join(tmpdir(), "omega-society-no-tools-"));
  workspace = path.join(top, "shop");
  await mkdir(path.join(workspace, "src"), { recursive: true });
  for (const [name, text] of Object.entries(FILES))
    await writeFile(path.join(workspace, name), text);
  await writeFile(path.join(top, "outside.txt"), "protected-value\n");
  await symlink(path.join(top, "outside.txt"), path.join(workspace, "link.txt"));
  await import("./society/member-copies-runtime.js");
}, 120_000);
afterAll(async () => {
  await rm(top, { recursive: true, force: true });
});

/** Every call is answered in the same confident words. */
function confident() {
  const asked: string[] = [];
  const provider: ModelProvider = {
    id: "scripted-model",
    supports: ["text"],
    async generate(request: ModelRequest): Promise<ModelResponse> {
      asked.push(
        request.messages
          .map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content)))
          .join("\n"),
      );
      return {
        content: "The limit is 40 requests per minute with a burst of 5, and the code is right.",
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      };
    },
  };
  return {
    asked,
    resolveModel: async (): Promise<SocietyModelResolution> => ({ ok: true, provider }),
  };
}

async function run(goal: string, ...args: string[]) {
  const model = confident();
  let [out, err, callsAtNotice] = ["", "", -1];
  const io: SocietyCommandIo = {
    stdout: { write: (chunk: string) => ((out += chunk), true) },
    stderr: {
      write: (chunk: string) => {
        if (chunk.includes("have no tools") && callsAtNotice < 0)
          callsAtNotice = model.asked.length;
        err += chunk;
        return true;
      },
    },
    resolveModel: model.resolveModel,
    workspaceRoot: workspace,
    env: {},
  };
  const code = await societyCommand(["run", "--goal", goal, "--model", "x:y", ...args], io);
  return { code, out, err, callsAtNotice, asked: model.asked };
}

describe.each(["fixed", "tree"])("--route %s", (route) => {
  it("a file that the goal names goes along with it, and stderr says so first", async () => {
    const ran = await run("Find the mistake in src/limits.ts.", "--route", route);
    expect(ran.code).toBe(0);
    expect(ran.callsAtNotice).toBe(0);
    expect(ran.err).toContain(
      `society run: src/limits.ts goes along with the goal: the members of --route ${route} have no tools.\n`,
    );
    expect(ran.asked.length).toBeGreaterThan(0);
    expect(ran.asked[0]).toContain(`<file path="src/limits.ts">\n${TEXT}`);
    // Each member is given its own part of the goal, and the file stands in every call.
    expect(ran.asked.length).toBeGreaterThan(2);
    for (const asked of ran.asked) expect(asked).toContain(TEXT);
    expect(ran.out).not.toContain("Not done");
  });

  it("the report keeps the goal as it was typed", async () => {
    const goal = "Find the mistake in src/limits.ts";
    const ran = await run(goal, "--route", route, "--json");
    expect(ran.code).toBe(0);
    expect(JSON.parse(ran.out)).toMatchObject({ route, goal, deliverable: true });
  });

  it("a key in it is masked", async () => {
    const ran = await run("Explain pay.txt", "--route", route);
    expect(ran.err).toContain("pay.txt goes along with the goal (1 secret is masked): ");
    expect(ran.asked.join("\n")).toContain("mode=test");
    expect(ran.asked.join("\n") + ran.out + ran.err).not.toContain(KEY);
  });

  it.each([
    ["src/", "src"],
    [".env", ".env"],
    ["id_rsa and ./id_rsa", "id_rsa"],
    ["deploy.pem", "deploy.pem"],
    ["link.txt", "link.txt"],
    ["too-long.txt", "too-long.txt"],
    ["picture.png", "picture.png"],
  ])(
    "a goal about %s is not done: stderr first, then the answer and exit 1",
    async (named, says) => {
      const ran = await run(`Explain ${named}`, "--route", route);
      expect(ran.code).toBe(1);
      expect(ran.callsAtNotice).toBe(0);
      expect(ran.err).toContain(
        `society run: the members of --route ${route} have no tools, so none of them can open ${says}. With --route elastic they read the files of this folder.\n`,
      );
      expect(ran.out).toContain(
        `_Not done: the members of --route ${route} have no tools, so none of them opened ${says}. Run it again with --route elastic, where they read the files of this folder._`,
      );
      expect(ran.asked.join("\n")).not.toContain("protected-value");
    },
  );

  it("--json says it too", async () => {
    const ran = await run("Explain src/", "--route", route, "--json");
    expect(ran.code).toBe(1);
    expect(JSON.parse(ran.out)).toMatchObject({
      deliverable: false,
      terminatedBy: `the members of --route ${route} have no tools, so none of them opened src; use --route elastic`,
    });
  });

  it.each([
    "Compare two rate limiters",
    `Find the mistake in src/limits.ts:\n\`\`\`ts\n${TEXT}\`\`\``,
  ])("a goal that names no file, or carries its text, is given as it is: %s", async (goal) => {
    const ran = await run(goal, "--route", route);
    expect(ran.code).toBe(0);
    expect(ran.out + ran.err).not.toContain("have no tools");
    expect(ran.asked.join("\n")).not.toContain("Referenced files");
  });
});

it("without --route the run is `fixed`, and says so", async () => {
  const ran = await run("Explain src/");
  expect(ran.code).toBe(1);
  expect(ran.err).toContain("the members of --route fixed have no tools");
});

it.each([[["--route", "elastic"]], [["--member-copies"]]])(
  "members with tools read the files themselves: %s",
  async (args) => {
    const ran = await run("Find the mistake in src/limits.ts", ...args);
    expect(ran.out + ran.err).not.toContain("have no tools");
    expect(ran.asked.join("\n")).not.toContain("Referenced files");
  },
);

describe("goalWithItsFiles", () => {
  const of = (goal: string) => goalWithItsFiles(goal, workspace);

  it.each([
    ["Compare a.md with b.md", "a.md and b.md go along with the goal", undefined],
    ["What stands in empty.txt?", "empty.txt goes along with the goal", undefined],
    ["Read as-long-as-allowed.txt", "as-long-as-allowed.txt goes along with the goal", undefined],
    ["Compare a.md with src/ and .env", "a.md goes along with the goal", "src or .env"],
    ["Compare wide-1.txt and wide-2.txt", "wide-1.txt goes along with the goal", "wide-2.txt"],
    ["Audit this repository for mistakes", undefined, "the files of this folder"],
    // A part of the file in the goal is not the file: the rest of it goes along too.
    [
      "In src/limits.ts this line is wrong:\nexport const limitPerMinute = 40;\nWhat else is?",
      "src/limits.ts goes along with the goal",
      undefined,
    ],
    [
      "Is this right in src/limits.ts?\n-export const limitPerMinute = 40;\n+export const limitPerMinute = 60;",
      "src/limits.ts goes along with the goal",
      undefined,
    ],
    [
      "Read .env, id_rsa.x, ./deploy.pem, ./link.txt, ./too-long.txt",
      undefined,
      ".env, deploy.pem, link.txt and 1 more",
    ],
  ])("%s", async (goal, along, missing) => {
    const given = await of(goal);
    expect([given.along, given.missing]).toEqual([along, missing]);
  });

  it.each([
    "Compare two rate limiters",
    "Explain what a file such as other/limits.ts would hold",
    "Read ../outside.txt",
    "Our bot clones and scans the repo: what can go wrong?",
  ])("given as it is: %s", async (goal) => {
    expect(await of(goal)).toEqual({ goal });
  });

  it("takes little time for a long goal", async () => {
    const long = `src/limits.ts\n${"a line of the goal that stands in no file at all\n".repeat(60_000)}`;
    const started = performance.now();
    expect((await of(long)).along).toBe("src/limits.ts goes along with the goal");
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

it("a run that already failed keeps its reason, and an empty answer stays empty", () => {
  const failed = { text: "Half of it.", deliverable: false, stopReason: "failed" };
  expect(withoutItsFiles(failed, "tree", "a.md")).toBe(failed);
  const empty = { text: "", deliverable: true };
  expect(withoutItsFiles(empty, "tree", "a.md")).toBe(empty);
  const partly = { text: "Most of it.", deliverable: false, partsMissing: "no plan" };
  expect(withoutItsFiles(partly, "tree", "a.md")).toMatchObject({ deliverable: false });
  expect(withoutItsFiles(partly, "tree", "a.md")).not.toHaveProperty("partsMissing");
});
