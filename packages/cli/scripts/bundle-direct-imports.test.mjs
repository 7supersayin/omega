import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { directImportsPlugin } from "./bundle-direct-imports.mjs";
import { assertChatStart, loadedAtOnce } from "./bundle-start-graph.mjs";

let root;
const at = (name) => path.join(root, "packages", ...name.split("/"));
const write = (name, text) => {
  mkdirSync(path.dirname(at(name)), { recursive: true });
  writeFileSync(at(name), text);
};
const step = (options = {}) => directImportsPlugin({ repoRoot: root, ...options });

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-direct-imports-")));
  write(
    "core/package.json",
    JSON.stringify({
      name: "@omega/core",
      exports: { ".": { import: "./dist/index.js" }, "./parts": "./dist/parts/index.js" },
    }),
  );
  write(
    "core/dist/index.js",
    '/** all */\nexport * from "./small.js";\nexport { big as large } from "./big.js";\nexport * from "./parts/index.js";\nexport * from "./routes.js";\n',
  );
  write("core/dist/small.js", "export const small = 1;\nexport function other() {}\n");
  write("core/dist/big.js", 'import "./clock.js";\nexport const big = 2;\n');
  write("core/dist/clock.js", "export const started = Date.now();\n");
  write("core/dist/parts/index.js", 'export * from "./one.js";\n');
  write("core/dist/parts/one.js", "export class One {}\n");
  write(
    "core/dist/routes.js",
    'import { small } from "./small.js";\nexport const routes = new Map();\nroutes.set("a", small);\n',
  );
  write("cli/package.json", JSON.stringify({ name: "@omega/cli" }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the step that points imports at the defining files", () => {
  it("names the defining file, keeps other names and the numbers of the lines", () => {
    write(
      "cli/dist/chat/a.js",
      'import {\n  small,\n  large as l,\n} from "@omega/core";\nimport { One } from "@omega/core/parts";\nuse(small, l, One);\n',
    );
    const text = step().direct(at("cli/dist/chat/a.js"));
    expect(text).toContain('import { small } from "../../../core/dist/small.js";');
    expect(text).toContain('import { big as l } from "../../../core/dist/big.js";');
    expect(text).toContain('import { One } from "../../../core/dist/parts/one.js";');
    expect(text).not.toContain("@omega/core");
    expect(text.split("\n")).toHaveLength(7);
    expect(text.split("\n")[5]).toBe("use(small, l, One);");
  });

  it("keeps each module behind the index file that does something when it loads", () => {
    write("cli/dist/b.js", 'import { small } from "@omega/core";\n');
    const text = step().direct(at("cli/dist/b.js"));
    expect(text).toContain('import "../../core/dist/routes.js";'); // has a statement of its own
    expect(text).toContain('import "../../core/dist/clock.js";'); // another module wants it without a name
    expect(text).not.toContain("big.js");
    expect(text).not.toContain("one.js");
  });

  it("leaves out only the modules that were read and named", () => {
    write("cli/dist/b.js", 'import { small } from "@omega/core";\n');
    const text = step({ ownThingsOnly: new Set(["core/dist/routes.js"]) }).direct(
      at("cli/dist/b.js"),
    );
    expect(text).not.toContain("routes.js");
  });

  it("an import without names loads what does something, and nothing else", () => {
    write("cli/dist/c.js", '// load only\nimport "@omega/core";\n');
    const text = step().direct(at("cli/dist/c.js"));
    expect(text).toContain("routes.js");
    expect(text).not.toContain("one.js");
    expect(text).not.toContain("@omega/core");
  });

  it("changes a name that is passed on by a file with code of its own", () => {
    write("cli/dist/d.js", 'export { small as tiny } from "@omega/core";\nexport const own = 1;\n');
    expect(step().direct(at("cli/dist/d.js"))).toContain(
      'export { small as tiny } from "../../core/dist/small.js";',
    );
  });

  it("points a file that only passes on single names at the defining files, and leaves an index file as it is", () => {
    write("cli/dist/passes.js", 'export { small } from "@omega/core";\n');
    expect(step().direct(at("cli/dist/passes.js"))).toContain(
      'export { small } from "../../core/dist/small.js";',
    );
    expect(step().direct(at("core/dist/index.js"))).toBeUndefined();
  });

  it("does not touch a name that no file of ours defines, a namespace, or text that only looks like an import", () => {
    write(
      "cli/dist/e.js",
      'import { gone } from "@omega/core";\nimport * as all from "@omega/core";\nconst text = `\nimport { small } from "@omega/core";\n`;\n',
    );
    expect(step().direct(at("cli/dist/e.js"))).toBeUndefined();
  });

  it.each([
    [
      "a call that reaches another file",
      'import { add } from "../small.js";\nexport const id = add("one");\n',
      true,
    ],
    [
      "a call on something of another file",
      'import { list } from "../small.js";\nexport const size = list.push(1);\n',
      true,
    ],
    [
      "a static block of a class",
      'import { list } from "../small.js";\nexport class One { static { list.push(1); } }\n',
      true,
    ],
    [
      "a static field of a class",
      'import { add } from "../small.js";\nexport class One { static id = add(1); }\n',
      true,
    ],
    [
      "an object that another file defines",
      'import { Kind } from "../small.js";\nexport const one = new Kind();\n',
      true,
    ],
    ["an assignment to something shared", "export const one = (globalThis.one = 1);\n", true],
    ["a listener of the process", 'export const all = process.on("exit", () => {});\n', true],
    [
      "a shared place that whoever comes first makes",
      'export const all = (globalThis[Symbol.for("omega.all")] ??= new Map());\n',
      false,
    ],
    [
      "an assignment to a variable of its own",
      "let own;\nexport const one = (own = () => 1);\n",
      false,
    ],
    ["a question to the process", "export const here = process.cwd();\n", false],
    [
      "a function that runs later",
      'import { add } from "../small.js";\nexport const later = () => add("one");\nexport class One { id = add(1); }\n',
      false,
    ],
    [
      "a call that only reads",
      'import { list } from "../small.js";\nexport const all = list.map(String).join(" ");\n',
      false,
    ],
    [
      "a call that was read and only builds",
      'import { regExpTester } from "../small.js";\nexport const isOne = regExpTester(/one/);\n',
      false,
    ],
    [
      "a call of its own function",
      "export const own = make();\nfunction make() { return 1; }\n",
      false,
    ],
    // The limit of this step. Such a file has to be imported by name where it is needed.
    [
      "NOT SEEN: its own function that changes another file",
      'import { list } from "../small.js";\nconst put = () => list.push(1);\nexport const size = put();\n',
      false,
    ],
  ])("%s, inside a declaration", (_name, text, isKept) => {
    write("core/dist/parts/one.js", text);
    write("cli/dist/b.js", 'import { small } from "@omega/core";\n');
    const direct = step().direct(at("cli/dist/b.js"));
    expect(direct.includes("parts/one.js")).toBe(isKept);
  });

  it("stops when a file behind the index file is missing", () => {
    write("cli/dist/g.js", 'import { small } from "@omega/core";\n');
    rmSync(at("core/dist/clock.js"));
    expect(() => step().direct(at("cli/dist/g.js"))).toThrow(
      /big\.js names \.\/clock\.js, which is not there/,
    );
  });
});

describe("an index file that is loaded at first use", () => {
  const direct = (text) => {
    write("cli/dist/late.js", text);
    return step().direct(at("cli/dist/late.js"));
  };

  it("asks only for the names that the file takes, in either form", () => {
    expect(
      direct(
        'export async function a() {\n  const { small, large: l } = await import("@omega/core");\n  return [small, l];\n}\n',
      ),
    ).toContain('await import("omega-named:core/dist/index.js?large,small")');
    expect(
      direct(
        'export async function a() {\n  try {\n    const core = await import("@omega/core");\n    return core\n      .other(core.small);\n  } catch {}\n}\n',
      ),
    ).toContain('await import("omega-named:core/dist/index.js?other,small")');
  });

  it("goes together with the named imports of the same file", () => {
    const text = direct(
      'import { small } from "@omega/core";\nexport const a = async () => {\n  const { large } = await import("@omega/core");\n  return large + small;\n};\n',
    );
    expect(text).toContain('import { small } from "../../core/dist/small.js";');
    expect(text).toContain('await import("omega-named:core/dist/index.js?large")');
    expect(text).not.toContain("@omega/core");
  });

  it.each([
    ["hands the whole on", 'const core = await import("@omega/core");\nuse(core, core.small);\n'],
    ["reads a computed name", 'const core = await import("@omega/core");\nuse(core[name]);\n'],
    ["exports the whole", 'export const core = await import("@omega/core");\n'],
    ["takes the rest", 'const { small, ...rest } = await import("@omega/core");\n'],
    ["keeps it in a variable", 'let core = await import("@omega/core");\nuse(core.small);\n'],
    ["asks for a name that is not there", 'const { gone } = await import("@omega/core");\n'],
    ["does not wait for it", 'const later = import("@omega/core");\nuse(later);\n'],
    ["names another index file", 'const { One } = await import("@omega/core/parts");\n'],
  ])("stays as it is when the file %s", (_what, text) => {
    expect(direct(text)).toBeUndefined();
  });
});

/** Bundles these start points with the CLI's esbuild. */
async function bundle(entryPoints, plugins = [step().plugin]) {
  const outdir = path.join(root, `out-${plugins.length}`);
  const { metafile } = await esbuild.build({
    absWorkingDir: root,
    entryPoints,
    outdir,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    metafile: true,
    logLevel: "silent",
    plugins,
  });
  // In a process of its own, as the installed program: the test runner loads modules its own way.
  const run = (name) => {
    const url = JSON.stringify(pathToFileURL(path.join(outdir, `${name}.mjs`)).href);
    return JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `process.stdout.write(JSON.stringify({ ...(await import(${url})) }))`,
        ],
        { encoding: "utf8" },
      ),
    );
  };
  const loads = (entry) =>
    [...loadedAtOnce(metafile, [entry])]
      .flatMap((file) =>
        Object.entries(metafile.outputs[file].inputs)
          .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
          .map(([input]) => path.basename(input)),
      )
      .sort();
  return { metafile, run, loads };
}

describe("a bundle with this step", () => {
  const entries = { user: "packages/cli/dist/user.js", other: "packages/cli/dist/other.js" };
  beforeEach(() => {
    write(
      "core/dist/routes.js",
      'import { routes } from "./registry.js";\nroutes.push("ollama");\nexport const vendors = 1;\n',
    );
    write("core/dist/registry.js", "export const routes = [];\n");
    write(
      "core/dist/index.js",
      'export * from "./small.js";\nexport * from "./big.js";\nexport * from "./registry.js";\nexport * from "./routes.js";\n',
    );
    write(
      "cli/dist/other.js",
      'import { big } from "../../core/dist/index.js";\nexport const said = big;\n',
    );
    write(
      "cli/dist/user.js",
      'import { small, routes } from "../../core/dist/index.js";\nexport const said = [small, ...routes];\n',
    );
  });
  it("loads the files that define the names and the ones that do something, and says the same", async () => {
    const [before, after] = [await bundle(entries, []), await bundle(entries)];
    expect([before.run("user").said, after.run("user").said]).toEqual([
      [1, "ollama"],
      [1, "ollama"],
    ]);
    expect(before.loads("cli/dist/user.js")).toContain("big.js");
    expect(after.loads("cli/dist/user.js")).toEqual([
      "clock.js",
      "registry.js",
      "routes.js",
      "small.js",
      "user.js",
    ]);
  });
  it("at first use, brings the names that are taken and the ones that do something, and none of the rest", async () => {
    mkdirSync(at("cli/node_modules/@omega"), { recursive: true });
    symlinkSync(at("core"), at("cli/node_modules/@omega/core")); // as pnpm links it, for the bundle without the step
    write(
      "cli/dist/user.js",
      'import { routes } from "@omega/core";\nconst { small } = await import("@omega/core");\nconst core = await import("@omega/core");\nexport const said = [small, core.routes === routes, ...core.routes];\n',
    );
    const kept = ({ metafile }) =>
      Object.values(metafile.outputs)
        .flatMap(({ inputs }) => Object.entries(inputs))
        .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
        .map(([input]) => path.basename(input));
    const only = { user: entries.user };
    const [before, after] = [await bundle(only, []), await bundle(only)];
    expect(before.run("user").said).toEqual([1, true, "ollama"]);
    expect(after.run("user").said).toEqual([1, true, "ollama"]);
    expect(kept(before)).toContain("big.js");
    expect(kept(after)).not.toContain("big.js");
    expect(kept(after)).toEqual(expect.arrayContaining(["registry.js", "routes.js", "small.js"]));
  });
  it("has what a chat start may load counted per package, and names a package over its limit or without one", async () => {
    const { metafile } = await bundle(entries);
    const stages = (limits) => [{ stage: "the chat", entries: ["cli/dist/user.js"], limits }];
    expect(assertChatStart(metafile, stages({ core: 1, cli: 1 }), [])).toEqual([
      "the chat: 0.0 MB in 2 files",
    ]);
    expect(() => assertChatStart(metafile, stages({ cli: 1 }), [])).toThrow(
      /others 0\.00 MB \(limit 0\)/,
    );
    expect(() => assertChatStart(metafile, stages({ core: 0, cli: 1 }), [])).toThrow(
      /core 0\.00 MB \(limit 0\)/,
    );
    expect(() =>
      assertChatStart(metafile, stages({ core: 1, cli: 1 }), ["core/dist/small.js"]),
    ).toThrow("omega chat would load packages/core/dist/small.js before the chat is ready");
  });
});
