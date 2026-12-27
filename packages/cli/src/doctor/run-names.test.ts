/** `omega doctor` tells the owner of a served project whom its runs were for, before an update checks it, and changes nothing. */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runDoctorCommand } from "./doctor-command.js";
import { runNameRows, splitStoreArgument } from "./run-names.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A project with the store of an earlier version: `runs` are [who signed in, userId]. */
function project(
  runs: readonly (readonly [string, string])[],
  store = path.join(".omega", "serve", "studio.sqlite"),
): string {
  const root = mkdtempSync(path.join(tmpdir(), "omega-doctor-names-"));
  dirs.push(root);
  const file = path.join(root, store);
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE studio_runs (id TEXT, created_at TEXT, input_json TEXT); CREATE TABLE studio_run_links (run_id TEXT, thread_id TEXT)",
  );
  const receipts = new DatabaseSync(file.replace(/\.sqlite$/, "-audit.sqlite"));
  receipts.exec(
    "CREATE TABLE omega_audit_log (entry_id TEXT, recorded_at TEXT, authorization_json TEXT)",
  );
  for (const [index, [actor, userId]] of runs.entries()) {
    const runId = String(index);
    db.prepare("INSERT INTO studio_runs VALUES (?, ?, ?)").run(
      runId,
      "2026-01-03T00:00:00.000Z",
      JSON.stringify({ input: "hello", userId }),
    );
    const studioReceipt = { action: "run.start", actor, runId, threadId: null };
    receipts
      .prepare("INSERT INTO omega_audit_log VALUES (?, ?, ?)")
      .run(runId, "", JSON.stringify({ metadata: { studioReceipt } }));
  }
  db.close();
  receipts.close();
  return root;
}
const people = [
  ["user:a-1", "ada@shop.test"],
  ["user:b-2", "b-2"],
  ["user:shop", "one"],
  ["user:shop", "two"],
  ["user:shop", "three"],
  ["token", "x"],
] as const;
const measured = async (root: string, manifest?: Record<string, unknown>, store?: string) =>
  (await runNameRows(root, manifest, store)).map((row) => row.measured);

describe("omega doctor on the store of a served project", { timeout: 60_000 }, () => {
  it("says how many people will need a name from the sign-in, and which callers ran for others", async () => {
    const [first, second, ...rest] = await measured(project(people));
    expect(rest).toEqual([]);
    expect(first).toContain("1 of 2 signed-in people were named in another way");
    expect(first).toContain("last here before 2026-01-03");
    expect(second).toContain('"shop" has run for 3 people');
    expect(second).toContain("Read from .omega");
  });

  it("names a program that is close to the line, before the update refuses its next customer", async () => {
    const [, near, ...rest] = await measured(
      project([
        ["user:bot", "one"],
        ["user:bot", "two"],
      ]),
    );
    expect(rest).toEqual([]);
    expect(near).toContain('"bot" has run under 2 names');
    expect(near).toContain('principal.id === "bot" ? { allow: true, actsForUsers: true }');
  });

  it("changes nothing in the store's folder", async () => {
    const root = project(people);
    const folder = path.join(root, ".omega", "serve");
    const state = () =>
      readdirSync(folder)
        .sort()
        .map((name) => [
          name,
          createHash("sha256")
            .update(readFileSync(path.join(folder, name)))
            .digest("hex"),
        ]);
    const before = state();
    expect(await measured(root)).toHaveLength(2);
    expect(state()).toEqual(before);
  });

  it("says nothing without a store, without signed-in callers, and once the project has said who acts for users", async () => {
    expect(await measured(path.join(tmpdir(), "omega-no-such-project"))).toEqual([]);
    expect(await measured(project([["token", "ada"]]))).toEqual([]);
    expect(await measured(project(people), { auth: { actsForUsers: false } })).toEqual([]);
    expect(await measured(project(people), { auth: { path: "./auth.mjs:auth" } })).toHaveLength(2);
  });

  it("says so when people signed in and the store holds none of their runs", async () => {
    const root = project(people);
    const db = new DatabaseSync(path.join(root, ".omega", "serve", "studio.sqlite"));
    db.exec("DELETE FROM studio_runs");
    db.close();
    const [line, ...rest] = await measured(root);
    expect(rest).toEqual([]);
    expect(line).toContain("holds none of their runs");
  });

  it("reads the store that --store names, and says when it cannot", async () => {
    const root = project(people, path.join("data", "runs.sqlite"));
    expect(await measured(root)).toEqual([]);
    expect(await measured(root, undefined, path.join("data", "runs.sqlite"))).toHaveLength(2);
    expect(await measured(root, undefined, "not-there.sqlite")).toEqual([
      "no store at not-there.sqlite",
    ]);
    writeFileSync(path.join(root, "broken.sqlite"), "no database");
    expect((await measured(root, undefined, "broken.sqlite"))[0]).toContain(
      "broken.sqlite could not be read",
    );
  });

  it("takes --store in both spellings, and is a warning that leaves the exit code at 0", async () => {
    expect(splitStoreArgument(["--json", "--store", "a", "--online"])).toEqual({
      store: "a",
      rest: ["--json", "--online"],
    });
    expect(splitStoreArgument(["--store=a"])).toEqual({ store: "a", rest: [] });
    expect(() => splitStoreArgument(["--store"])).toThrow("Missing value for --store.");
    const root = project(people);
    const out: string[] = [];
    const home = path.join(root, "home");
    const env = {
      HOME: home,
      USERPROFILE: home,
      OMEGA_HOME: home,
      PATH: process.env.PATH,
      OMEGA_DOCTOR_BROWSER_PROBE: "off",
      OMEGA_TELEMETRY: "0",
    };
    const io = {
      env,
      workspace: root,
      stdout: {
        write: (text: string) => {
          out.push(text);
          return true;
        },
      },
    };
    expect(
      await runDoctorCommand(["--json"], io as unknown as Parameters<typeof runDoctorCommand>[1]),
    ).toBe(0);
    const rows = JSON.parse(out.join("")).checks.filter(
      (row: { id: string }) => row.id === "run-names",
    );
    expect(rows.map((row: { status: string }) => row.status)).toEqual(["warn", "warn"]);
  });
});
