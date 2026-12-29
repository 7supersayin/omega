// What a project's bundle does with the credentials that the run signs in with: judged by what is in the archive.
import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { leaveOutOfBundles, withBundleCredentials } from "./bundle-credentials.js";
import { bundleProject } from "./bundle.js";
import { readTar } from "./tar.js";

const FIRST = ["made", "up", "first", "part", "0001"].join("-"),
  SECOND = ["made", "up", "second", "part", "0002"].join("-");
let home: string, project: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-own-keys-"));
  project = path.join(home, "project");
  mkdirSync(path.join(project, "keys"), { recursive: true });
  writeFileSync(path.join(project, "agent.ts"), "export const agent = 1;\n");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const put = (name: string, text: string) => {
  const file = path.join(project, name);
  writeFileSync(file, text);
  return file;
};

function pack(files: readonly string[], ...added: readonly (readonly string[])[]) {
  const found: string[] = [];
  const bundle = withBundleCredentials(
    {
      files: () => files,
      found: ({ path: name, leftOut }) => found.push(`${leftOut ? "out" : "in"} ${name}`),
    },
    () => {
      for (const parts of added) leaveOutOfBundles(...parts);
      return bundleProject(project);
    },
  );
  const packed = readTar(gunzipSync(bundle.archive));
  return {
    bundle,
    found,
    names: packed.map((entry) => entry.path),
    text: packed.map((entry) => entry.data.toString("utf8")).join("\n"),
  };
}

describe("a credential that the run signs in with", () => {
  it("is not packed, whatever its file is called and wherever a copy of it lies", () => {
    const file = put("my-notes.txt", `${FIRST}\n${SECOND}\n`);
    put("keys/copy", `\uFEFF${FIRST}\r\n\r\n  ${SECOND}`);
    linkSync(file, path.join(project, "keys/link"));
    const { bundle, found, names, text } = pack([path.join(project, "keys/../my-notes.txt")]);
    expect(names).toEqual(["agent.ts"]);
    expect(text).not.toContain(FIRST);
    expect(text).not.toContain(SECOND);
    expect(found).toEqual(["out keys/copy", "out keys/link", "out my-notes.txt"]);
    expect(bundle.excluded).toContainEqual({ path: "my-notes.txt", reason: "secret" });
  });

  it("is not packed either when it came from elsewhere than a file", () => {
    put("token.txt", `${SECOND}\n`);
    expect(pack([], [SECOND])).toMatchObject({ names: ["agent.ts"], found: ["out token.txt"] });
  });

  it("is packed in a file that holds other things too, and its name is told once", () => {
    put("config.ts", `export const key = "${SECOND}";\n`);
    const { bundle, found, names } = pack([put("key.txt", `${FIRST}\n${SECOND}\n`)]);
    expect(names).toEqual(["agent.ts", "config.ts"]);
    expect(found).toEqual(["in config.ts", "out key.txt"]);
    expect(bundle.excluded.map((item) => item.path)).toEqual(["key.txt"]);
  });

  it("the first part alone, a name and no secret, is no reason to say anything", () => {
    put("config.ts", `export const account = "${FIRST}";\n`);
    expect(pack([], [FIRST, SECOND])).toMatchObject({
      names: ["agent.ts", "config.ts"],
      found: [],
    });
  });

  it("a short one takes only its own file out, not another one with the same text", () => {
    put("VERSION", "1.0\n");
    const { names } = pack([put("token", "1.0")]);
    expect(names).toEqual(["VERSION", "agent.ts"]);
  });

  it("a file that is not there, or no file, stops nothing", () => {
    expect(pack([path.join(home, "none"), project]).names).toEqual(["agent.ts"]);
  });

  it("changes nothing in a project without one", () => {
    put("empty.txt", "");
    const outside = path.join(home, "key.txt");
    writeFileSync(outside, `${FIRST}\n${SECOND}\n`);
    const plain = bundleProject(project);
    const { bundle, found } = pack([outside]);
    expect(bundle.sha256).toBe(plain.sha256);
    expect(bundle.excluded).toEqual(plain.excluded);
    expect(found).toEqual([]);
  });
});
