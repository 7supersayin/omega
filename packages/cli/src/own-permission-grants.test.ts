import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  FilePermissionStore,
  PermissionController,
  type PermissionGrantRecord,
  type PermissionRequestRecord,
  type ToolPermissionRequirement,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approvalKey } from "./chat/approval-rules.js";
import { resolveDirectoryKey } from "./chat/directory-trust.js";
import { OwnPermissionStore, ownPermissionGrantsPath } from "./own-permission-grants.js";
import { permissionYesIn, permissionYesSigner } from "./permission-yes.js";

/** Runs once as soon as the lock on the record in the Omega home is held. */
const onLocked = vi.hoisted(() => ({ run: undefined as (() => void) | undefined }));
vi.mock("./chat/directory-trust-lock.js", async (original) => {
  const real = await original<typeof import("./chat/directory-trust-lock.js")>();
  const withFileLock: typeof real.withFileLock = (file, fn, options) =>
    real.withFileLock(
      file,
      () => {
        const run = onLocked.run;
        onLocked.run = undefined;
        run?.();
        return fn();
      },
      options,
    );
  return { ...real, withFileLock };
});

const AT = "2026-12-01T00:00:00.000Z";
const grant = (patch: Partial<PermissionGrantRecord> = {}): PermissionGrantRecord => ({
  id: "perm_grant_1",
  requestId: "perm_req_1",
  status: "active",
  toolName: "orders_cancel",
  runId: "run",
  traceId: "trace",
  agentId: "agent",
  sessionId: "session",
  callId: "call",
  duration: "per-call",
  permissions: [],
  argumentScope: "exact",
  arguments: { id: "ord-42" },
  grantedAt: AT,
  updatedAt: AT,
  ...patch,
});
const CALL = { toolName: "orders_cancel", agentId: "agent", arguments: { id: "ord-42" } };
/** Use a grant that was made here; which others count says `omega run`. */
const consume = (store: OwnPermissionStore) =>
  store.consumePerCallGrant({ ...CALL, match: (held) => store.isOwn(held) });

describe("OwnPermissionStore", () => {
  let root: string;
  let env: NodeJS.ProcessEnv;
  const storeOf = (folder: string): string =>
    path.join(root, folder, ".omega", "tool-permissions.json");
  const active = async (store: OwnPermissionStore): Promise<PermissionGrantRecord> =>
    (await store.listGrants({ status: "active" }))[0]!;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-own-grants-")));
    env = { OMEGA_HOME: path.join(root, "home") };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("vouches for a grant it made, in a later process and under another profile", async () => {
    await new OwnPermissionStore(storeOf("a"), env).createGrant(grant());
    const later = new OwnPermissionStore(storeOf("a"), { ...env, OMEGA_PROFILE: "work" });
    expect(later.isOwn(await active(later))).toBe(true);
    expect(await later.approvedHere("perm_req_1")).toBe(true);
    expect(await consume(later)).toMatchObject({ id: "perm_grant_1" });
  });

  it("does not vouch for a grant that was only written into the file", async () => {
    await new FilePermissionStore(storeOf("a")).createGrant(grant());
    const store = new OwnPermissionStore(storeOf("a"), env);
    expect(store.isOwn(await active(store))).toBe(false);
    expect(await store.approvedHere("perm_req_1")).toBe(false);
    expect(await consume(store)).toBeUndefined();
    expect((await active(store)).status).toBe("active"); // passed over, not used up
  });

  it.each([
    ["arguments", { arguments: { id: "ord-43" } }],
    ["argument scope", { argumentScope: "any" as const }],
    ["duration", { duration: "until-revoked" as const }],
    ["tool", { toolName: "orders_refund" }],
    ["agent", { agentId: "other" }],
    ["edited arguments", { approvedArguments: { id: "ord-1" } }],
    ["expiry", { expiresAt: "2999-01-01T00:00:00.000Z" }],
  ])("does not vouch for its own grant once the file changed its %s", async (_field, patch) => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    await store.createGrant(grant());
    await new FilePermissionStore(storeOf("a")).createGrant(grant(patch));
    expect(store.isOwn(await active(store))).toBe(false);
  });

  it("does not vouch for a store copied to another folder, or reached there through a link", async () => {
    await new OwnPermissionStore(storeOf("a"), env).createGrant(grant());
    mkdirSync(path.join(root, "copy", ".omega"), { recursive: true });
    writeFileSync(storeOf("copy"), readFileSync(storeOf("a")));
    mkdirSync(path.join(root, "linked"));
    symlinkSync(path.join(root, "a", ".omega"), path.join(root, "linked", ".omega"));
    for (const folder of ["copy", "linked"]) {
      const store = new OwnPermissionStore(storeOf(folder), env);
      expect(store.isOwn(await active(store)), folder).toBe(false);
    }
    // A link to the folder itself is the same folder.
    symlinkSync(path.join(root, "a"), path.join(root, "same"));
    const same = new OwnPermissionStore(storeOf("same"), env);
    expect(same.isOwn(await active(same))).toBe(true);
  });

  it("does not vouch for a grant made with another Omega home", async () => {
    await new OwnPermissionStore(storeOf("a"), {
      OMEGA_HOME: path.join(root, "other"),
    }).createGrant(grant());
    const store = new OwnPermissionStore(storeOf("a"), env);
    expect(store.isOwn(await active(store))).toBe(false);
  });

  it("uses a one-shot grant once, and a revoked grant never, when the old file is put back", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    await store.createGrant(grant());
    await store.createGrant(grant({ id: "perm_grant_2", duration: "until-revoked" }));
    const before = readFileSync(storeOf("a"));
    expect(await consume(store)).toBeDefined();
    await store.updateGrant("perm_grant_2", { status: "revoked" });
    writeFileSync(storeOf("a"), before);
    expect(await store.listGrants({ status: "active" })).toHaveLength(2);
    expect(await consume(store)).toBeUndefined();
    for (const held of await store.listGrants()) expect(store.isOwn(held), held.id).toBe(false);
  });

  it("calls a grant that was given on this computer over once it was used or revoked, and no other", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env, permissionYesSigner(storeOf("a"), env));
    const file = new FilePermissionStore(storeOf("a"));
    await store.createGrant(grant());
    await store.createGrant(grant({ id: "perm_grant_2", duration: "until-revoked" }));
    await file.createGrant(grant({ id: "perm_grant_file" }));
    const over = async (): Promise<boolean[]> => {
      const own = store.records();
      return (await store.listGrants()).map((held) => own.isOver(held));
    };
    const signed = await store.listGrants();
    expect(signed.map((held) => store.isOwn(held))).toEqual([true, true, false]); // the digest leaves the signature out
    expect(await over()).toEqual([false, false, false]);
    const before = readFileSync(storeOf("a"));
    expect(await consume(store)).toMatchObject({ id: "perm_grant_1" });
    await store.updateGrant("perm_grant_2", { status: "revoked" });
    writeFileSync(storeOf("a"), before);
    expect(await over()).toEqual([true, true, false]);
  });

  it("knows under every profile that a grant was used", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env, permissionYesSigner(storeOf("a"), env));
    await store.createGrant(grant());
    const before = readFileSync(storeOf("a"));
    const known = (env: NodeJS.ProcessEnv, held: PermissionGrantRecord) => [
      permissionYesIn(storeOf("a"), env)(held),
      new OwnPermissionStore(storeOf("a"), env).records().isOver(held),
    ];
    const work = { ...env, OMEGA_PROFILE: "work" };
    const held = await active(store);
    expect([known(env, held), known(work, held)]).toEqual([
      ["here", false],
      ["here", false],
    ]);
    expect(await consume(store)).toBeDefined();
    writeFileSync(storeOf("a"), before);
    expect([known(env, held), known(work, held)]).toEqual([
      ["here", true],
      ["here", true],
    ]);
  });

  it("does not call a grant over that a version signed which kept no digests", async () => {
    // The signature as that version wrote it.
    const hmac = (...parts: string[]): string =>
      createHmac("sha256", approvalKey(env, "make")!)
        .update(JSON.stringify(["omega-permission-yes/v1", ...parts]))
        .digest("hex");
    const { id, requestId, toolName, agentId, sessionId, duration, permissions } = grant();
    const covered = [
      id,
      requestId,
      toolName,
      agentId,
      null,
      null,
      sessionId,
      duration,
      permissions,
    ];
    const rest = ["exact", { id: "ord-42" }, null, null, null, null];
    const folder = hmac("folder", resolveDirectoryKey(path.join(root, "a")));
    const omegaGivenIn = `${folder}${hmac("grant", folder, JSON.stringify([...covered, ...rest]))}`;
    await new FilePermissionStore(storeOf("a")).createGrant(grant({ metadata: { omegaGivenIn } }));
    const store = new OwnPermissionStore(storeOf("a"), env);
    const held = await active(store);
    expect(permissionYesIn(storeOf("a"), env)(held)).toBe("here");
    expect(store.records().isOver(held)).toBe(false);
    expect(await store.consumePerCallGrant(CALL)).toMatchObject({ id: "perm_grant_1" });
  });

  it("does not use a grant that was used in a copy of the store after the caller looked", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env, permissionYesSigner(storeOf("a"), env));
    await store.createGrant(grant());
    const match = (): boolean => {
      writeFileSync(ownPermissionGrantsPath(env), '{"version":1,"stores":{}}'); // what the use there leaves
      return true;
    };
    expect(await store.consumePerCallGrant({ ...CALL, match })).toBeUndefined();
    expect(await active(store)).toMatchObject({ id: "perm_grant_1" });
  });

  it("uses a grant that it has no record of when the caller counts it", async () => {
    await new FilePermissionStore(storeOf("a")).createGrant(grant());
    const store = new OwnPermissionStore(storeOf("a"), env);
    expect(await store.consumePerCallGrant(CALL)).toMatchObject({ id: "perm_grant_1" });
    expect(await store.consumePerCallGrant(CALL)).toBeUndefined();
  });

  it("withdraws a grant under every name of its store, and in the folder that was copied or moved", async () => {
    const lasting = grant({ duration: "until-revoked" });
    const cwd = vi.spyOn(process, "cwd");
    try {
      // The store is behind a link in the project, and has another name from a folder below it.
      const linked = path.join(root, "a", "shared", "store.json");
      mkdirSync(path.join(root, "a", "below"), { recursive: true });
      mkdirSync(path.join(root, "elsewhere"));
      symlinkSync(path.join(root, "elsewhere"), path.dirname(linked));
      cwd.mockReturnValue(path.join(root, "a"));
      const above = new OwnPermissionStore(linked, env);
      await above.createGrant(lasting);
      const before = readFileSync(linked);
      cwd.mockReturnValue(path.join(root, "a", "below"));
      const below = new OwnPermissionStore(linked, env);
      expect(below.isOwn(lasting)).toBe(false); // the other name
      await below.updateGrant("perm_grant_1", { status: "revoked" });
      expect(below.forgotten).toBe(true);
      writeFileSync(linked, before);
      expect(above.isOwn(await active(above))).toBe(false);
    } finally {
      cwd.mockRestore();
    }
    // A folder that was moved, then a copy of a folder that is still there.
    for (const moved of [true, false]) {
      const [from, to] = [`from-${moved}`, `to-${moved}`];
      const first = new OwnPermissionStore(storeOf(from), env);
      await first.createGrant(lasting);
      cpSync(path.join(root, from), path.join(root, to), { recursive: true });
      if (moved) rmSync(path.join(root, from), { recursive: true });
      const second = new OwnPermissionStore(storeOf(to), env);
      await second.updateGrant("perm_grant_1", { status: "revoked" });
      expect(second.forgotten).toBe(true);
      expect(first.isOwn(lasting), String(moved)).toBe(false);
    }
  });

  it("gives a store the same name before and after its folder is made, also below a link", async () => {
    mkdirSync(path.join(root, "real"));
    symlinkSync(path.join(root, "real"), path.join(root, "link"));
    const file = path.join(root, "link", "run", "deeper", "store.json");
    const run = new OwnPermissionStore(file, env);
    mkdirSync(path.dirname(file), { recursive: true });
    await new OwnPermissionStore(file, env).createGrant(grant());
    expect(run.isOwn(await active(run))).toBe(true);
  });

  it("counts an approval under the name its request was queued by, once in all", async () => {
    const cwd = vi.spyOn(process, "cwd");
    try {
      // The project reaches the store through a link in it; from another folder the same path has another name.
      const file = path.join(root, "a", "shared", "store.json");
      for (const folder of ["a", "b", "elsewhere"]) mkdirSync(path.join(root, folder));
      symlinkSync(path.join(root, "elsewhere"), path.dirname(file));
      cwd.mockReturnValue(path.join(root, "a"));
      const run = new OwnPermissionStore(file, env);
      await run.createRequest(waiting("perm_req_1"));
      cwd.mockReturnValue(path.join(root, "b"));
      const approver = new OwnPermissionStore(file, env);
      await new PermissionController(approver, noExpiry).approve("perm_req_1");
      const held = await active(run);
      expect([run.isOwn(held), approver.isOwn(held)]).toEqual([true, true]);
      const before = readFileSync(file);
      expect(await consume(run)).toMatchObject({ requestId: "perm_req_1" });
      writeFileSync(file, before);
      for (const store of [run, approver]) expect(await consume(store)).toBeUndefined();
    } finally {
      cwd.mockRestore();
    }
  });

  /** A store in folder `a` behind a link in it, approved from folder `b`: its two names lead to one file, or to two. */
  const linkedStore = async (cwd: { mockReturnValue(folder: string): unknown }) => {
    const [link, real] = [path.join(root, "a", "shared"), path.join(root, "elsewhere")];
    for (const folder of ["a", "b", "elsewhere"]) mkdirSync(path.join(root, folder));
    symlinkSync(real, link);
    const from = (folder: string): OwnPermissionStore => {
      cwd.mockReturnValue(path.join(root, folder));
      return new OwnPermissionStore(path.join(link, "store.json"), env);
    };
    await from("a").createRequest(waiting("perm_req_1"));
    await new PermissionController(from("b"), noExpiry).approve("perm_req_1");
    const copyInPlace = (): void => {
      rmSync(link);
      cpSync(real, link, { recursive: true });
    };
    const linkAgain = (): void => {
      rmSync(link, { recursive: true });
      symlinkSync(real, link);
    };
    return { from, copyInPlace, linkAgain };
  };

  it("uses an approval once when the link to its store is a copy by then, and the link comes back", async () => {
    const cwd = vi.spyOn(process, "cwd");
    try {
      const { from, copyInPlace, linkAgain } = await linkedStore(cwd);
      copyInPlace();
      expect(await consume(from("a"))).toMatchObject({ requestId: "perm_req_1" });
      linkAgain();
      for (const folder of ["a", "b"]) {
        const store = from(folder);
        expect(store.isOwn(await active(store)), folder).toBe(false);
        expect(await consume(store), folder).toBeUndefined();
      }
    } finally {
      cwd.mockRestore();
    }
  });

  it("withdraws an approval when the link to its store is a copy by then, and the link comes back", async () => {
    const cwd = vi.spyOn(process, "cwd");
    try {
      const { from, copyInPlace, linkAgain } = await linkedStore(cwd);
      copyInPlace();
      const store = from("a");
      await store.updateGrant((await active(store)).id, { status: "revoked" });
      expect([store.known, store.forgotten]).toEqual([true, true]);
      linkAgain();
      for (const folder of ["a", "b"]) expect(await consume(from(folder)), folder).toBeUndefined();
    } finally {
      cwd.mockRestore();
    }
  });

  it.each(["a", "copy"])(
    "withdraws a grant whose store is exchanged while it is revoked, in folder %s",
    async (folder) => {
      const first = new OwnPermissionStore(storeOf("a"), env);
      await first.createGrant(grant());
      const full = readFileSync(storeOf("a"));
      mkdirSync(path.dirname(storeOf("copy")), { recursive: true });
      writeFileSync(storeOf(folder), '{"requests":[],"grants":[]}');
      // The file has the grant again by the time it is changed.
      const { updateGrant } = FilePermissionStore.prototype;
      const change = vi.spyOn(FilePermissionStore.prototype, "updateGrant");
      change.mockImplementationOnce(function (this: FilePermissionStore, ...args) {
        writeFileSync(storeOf(folder), full);
        return updateGrant.apply(this, args);
      });
      const store = new OwnPermissionStore(storeOf(folder), env);
      try {
        expect(await store.updateGrant("perm_grant_1", { status: "revoked" })).toMatchObject({
          status: "revoked",
        });
      } finally {
        change.mockRestore();
      }
      expect([store.known, store.forgotten]).toEqual([true, true]);
      writeFileSync(storeOf("a"), full);
      expect(first.isOwn(await active(first))).toBe(false);
      expect(await consume(first)).toBeUndefined();
    },
  );

  it("withdraws a grant made here also when its store is gone, lacks it or is damaged by then", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    for (const text of [undefined, '{"requests":[],"grants":[]}', "{"]) {
      await store.createGrant(grant());
      const full = readFileSync(storeOf("a"));
      rmSync(storeOf("a"));
      if (text !== undefined) writeFileSync(storeOf("a"), text);
      await expect(
        store.updateGrant("perm_grant_1", { status: "revoked" }),
        text,
      ).rejects.toThrow();
      writeFileSync(storeOf("a"), full);
      expect(store.isOwn(await active(store)), text).toBe(false);
      expect(await consume(store), text).toBeUndefined();
    }
  });

  it("keeps what it noted of a waiting request when its id is given for a grant's", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    const request = await store.createRequest(waiting("perm_req_1"));
    const revoke = () => store.updateGrant("perm_req_1", { status: "revoked" });
    await expect(revoke()).rejects.toThrow(/not found/);
    expect(store.isOwn(request)).toBe(true);
    await new FilePermissionStore(storeOf("a")).createGrant(grant({ id: "perm_req_1" }));
    expect(await revoke()).toMatchObject({ status: "revoked" });
    expect([store.isOwn(request), store.known]).toEqual([true, false]);
  });

  it("counts an approval in a copy of the store only there, and one here not behind another project's link", async () => {
    const here = new OwnPermissionStore(storeOf("a"), env);
    await here.createRequest(waiting("perm_req_1"));
    cpSync(path.join(root, "a"), path.join(root, "copy"), { recursive: true });
    mkdirSync(path.join(root, "linked"));
    symlinkSync(path.join(root, "a", ".omega"), path.join(root, "linked", ".omega"));
    const [copy, linked] = ["copy", "linked"].map(
      (name) => new OwnPermissionStore(storeOf(name), env),
    );
    const [there] = (await new PermissionController(copy!, noExpiry).approve("perm_req_1")).grants;
    expect([copy!.isOwn(there!), here.isOwn(there!)]).toEqual([true, false]);
    const [mine] = (await new PermissionController(here, noExpiry).approve("perm_req_1")).grants;
    expect([here.isOwn(mine!), linked!.isOwn(mine!)]).toEqual([true, false]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "says when the record in the Omega home cannot be read to withdraw a grant",
    async () => {
      const file = ownPermissionGrantsPath(env);
      for (const locked of [file, path.dirname(file)]) {
        const store = new OwnPermissionStore(storeOf("a"), env);
        await store.createGrant(grant());
        const mode = statSync(locked).mode;
        chmodSync(locked, 0o000);
        await store.updateGrant("perm_grant_1", { status: "revoked" });
        const gone = new OwnPermissionStore(storeOf("gone"), env);
        const change = gone.updateGrant("perm_grant_1", { status: "revoked" });
        await expect(change).rejects.toThrow(/not found/);
        chmodSync(locked, mode);
        expect([store.forgotten, gone.forgotten], locked).toEqual([false, false]);
      }
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "does not start a new record over one that it cannot read",
    async () => {
      const file = ownPermissionGrantsPath(env);
      const a = new OwnPermissionStore(storeOf("a"), env);
      await a.createGrant(grant());
      chmodSync(file, 0o000);
      const b = new OwnPermissionStore(storeOf("b"), env, permissionYesSigner(storeOf("b"), env));
      await b.createGrant(grant());
      chmodSync(file, 0o600);
      expect([b.signed, a.isOwn(await active(a))]).toEqual([false, true]);
    },
  );

  it("keeps the grants of two folders apart, and reads a damaged record as no approval", async () => {
    const a = new OwnPermissionStore(storeOf("a"), env);
    const b = new OwnPermissionStore(storeOf("b"), env);
    await a.createGrant(grant());
    await b.createGrant(grant({ id: "perm_grant_2" }));
    await a.updateGrant("perm_grant_1", { status: "revoked" });
    expect(b.isOwn(await active(b))).toBe(true);
    // A store that does not hold the grant takes nothing from the folder that does.
    await expect(a.updateGrant("perm_grant_2", { status: "revoked" })).rejects.toThrow(/not found/);
    expect(b.isOwn(await active(b))).toBe(true);
    for (const text of ["", "{", "[]", "null", '{"stores":7}', '{"stores":{"x":null}}']) {
      writeFileSync(ownPermissionGrantsPath(env), text);
      expect(b.isOwn(await active(b)), text).toBe(false);
      expect(await consume(b), text).toBeUndefined();
    }
    await b.createGrant(grant({ id: "perm_grant_3" }));
    expect(await consume(b)).toMatchObject({ id: "perm_grant_3" });
  });

  it("saves the grant and says so when the Omega home cannot take the record", async () => {
    writeFileSync(path.join(root, "home"), "a file, not a directory");
    const store = new OwnPermissionStore(storeOf("a"), env, permissionYesSigner(storeOf("a"), env));
    await store.createGrant(grant());
    expect(store.signed).toBe(false);
    expect(store.isOwn(await active(store))).toBe(false);
  });

  const waiting = (id: string): PermissionRequestRecord => {
    const { requestId, duration, argumentScope, grantedAt, ...call } = grant({ id });
    return {
      ...call,
      status: "pending",
      reason: "x",
      argumentKeys: ["id"],
      arguments: { id: "ord-42" },
      requestedAt: AT,
    };
  };

  it("shares a waiting request only when it was queued here and is unchanged", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    await new FilePermissionStore(storeOf("a")).createRequest(waiting("perm_req_file"));
    const offered: string[][] = [];
    const queue = (id: string): Promise<PermissionRequestRecord> =>
      store.upsertPendingRequest((pending) => {
        offered.push(pending.map((request) => request.id));
        return pending[0] ?? waiting(id);
      });
    expect((await queue("perm_req_own")).id).toBe("perm_req_own");
    expect((await queue("perm_req_other")).id).toBe("perm_req_own");
    const callers = [{ runId: "r", sessionId: "s", traceId: "t", callId: "c", requestedAt: AT }];
    await new FilePermissionStore(storeOf("a")).updateRequest("perm_req_own", { callers });
    expect((await queue("perm_req_other")).id).toBe("perm_req_other");
    expect(offered).toEqual([[], ["perm_req_own"], []]);

    // One that was decided and put back as waiting is not shared either.
    const held = await store.getRequest("perm_req_other");
    await store.updateRequest("perm_req_other", { status: "rejected" });
    await new FilePermissionStore(storeOf("a")).createRequest(held!);
    expect(await store.listRequests({ status: "pending" })).toContainEqual(held);
    expect((await queue("perm_req_third")).id).toBe("perm_req_third");
  });

  const caller = { runId: "r2", sessionId: "s2", traceId: "t", callId: "c", requestedAt: AT };
  const standing: ToolPermissionRequirement = {
    id: "orders",
    label: "Orders",
    surface: "network",
    grants: ["write"],
    scope: "account",
    reason: "x",
    risk: "high",
    duration: "until-revoked",
  };
  const noExpiry = { requestTtlMs: Number.POSITIVE_INFINITY }; // AT is a fixed day
  it.each<[string, Partial<PermissionRequestRecord>]>([
    ["arguments", { arguments: { id: "ord-43" } }],
    ["callers", { callers: [caller] }],
    ["permissions", { permissions: [standing] }],
    ["tool", { toolName: "orders_refund" }],
    ["reason", { reason: "Only reads." }],
  ])(
    "rejects instead of approving a request whose %s changed after it was queued here",
    async (_field, patch) => {
      const store = new OwnPermissionStore(storeOf("a"), env);
      const changed = { ...waiting("perm_req_1"), ...patch };
      await store.upsertPendingRequest(() => waiting("perm_req_1"));
      await new FilePermissionStore(storeOf("a")).createRequest(changed);
      const controller = new PermissionController(store, noExpiry);
      await expect(controller.approve("perm_req_1")).rejects.toThrow(
        /perm_req_1 was not approved: the store no longer holds it as your Omega noted it when it was queued.* now rejected\. Run the task again/,
      );
      expect(await store.listGrants()).toEqual([]);
      expect(await store.getRequest("perm_req_1")).toMatchObject({ status: "rejected" });
      // The run that comes next queues its own.
      const next = await store.upsertPendingRequest(([held]) => held ?? waiting("perm_req_2"));
      expect(next.id).toBe("perm_req_2");
      expect((await controller.approve("perm_req_2")).grants).toHaveLength(1);
    },
  );

  it.each<[string, (store: OwnPermissionStore) => Promise<unknown>]>([
    [
      "another run found it expired",
      (store) => new PermissionController(store).expireStaleRequests(),
    ],
    [
      "the person rejected it",
      (store) => new PermissionController(store, noExpiry).reject("perm_req_1"),
    ],
    [
      "the person approved it",
      (store) => new PermissionController(store, noExpiry).approve("perm_req_1"),
    ],
    [
      "its approval was refused",
      async (store) => {
        await new FilePermissionStore(storeOf("a")).updateRequest("perm_req_1", {
          callers: [caller],
        });
        await expect(
          new PermissionController(store, noExpiry).approve("perm_req_1"),
        ).rejects.toThrow();
      },
    ],
  ])(
    "does not approve a changed request that is put back as waiting after %s",
    async (_what, decide) => {
      const store = new OwnPermissionStore(storeOf("a"), env);
      await store.upsertPendingRequest(() => waiting("perm_req_1"));
      await decide(store);
      expect((await store.getRequest("perm_req_1"))?.status).not.toBe("pending");
      const before = await store.listGrants();
      const controller = new PermissionController(
        new OwnPermissionStore(storeOf("a"), env),
        noExpiry,
      );
      for (let time = 0; time < 2; time++) {
        const changed = { ...waiting("perm_req_1"), arguments: { id: "ord-43" } };
        await new FilePermissionStore(storeOf("a")).createRequest(changed);
        await expect(controller.approve("perm_req_1")).rejects.toThrow(/no longer holds it as/);
        expect(await store.listGrants()).toEqual(before);
        expect(await store.getRequest("perm_req_1")).toMatchObject({ status: "rejected" });
      }
      // Put back as it was queued, it is what was asked.
      await new FilePermissionStore(storeOf("a")).createRequest(waiting("perm_req_1"));
      expect((await controller.approve("perm_req_1")).grants).toMatchObject([
        { arguments: { id: "ord-42" } },
      ]);
    },
  );

  it("knows a request by its id when the way to the folder leads to another project by then", async () => {
    for (const folder of ["a", "b"]) mkdirSync(path.join(root, folder));
    const link = path.join(root, "current");
    symlinkSync(path.join(root, "a"), link);
    await new OwnPermissionStore(storeOf("current"), env).createRequest(waiting("perm_req_1"));
    const changed = { ...waiting("perm_req_1"), arguments: { id: "ord-43" } };
    await new FilePermissionStore(storeOf("b")).createRequest(changed);
    rmSync(link);
    symlinkSync(path.join(root, "b"), link);
    const there = new PermissionController(
      new OwnPermissionStore(storeOf("current"), env),
      noExpiry,
    );
    await expect(there.approve("perm_req_1")).rejects.toThrow(/no longer holds it as/);
    // Unchanged, as in a folder that was renamed, it is approved.
    await new FilePermissionStore(storeOf("c")).createRequest(waiting("perm_req_1"));
    const moved = new OwnPermissionStore(storeOf("c"), env);
    expect(
      (await new PermissionController(moved, noExpiry).approve("perm_req_1")).grants,
    ).toHaveLength(1);
    expect(moved.isOwn(await active(moved))).toBe(true);
  });

  it("drops the digest of a request 30 days after its decision, and no other", async () => {
    const a = new OwnPermissionStore(storeOf("a"), env);
    const b = new OwnPermissionStore(storeOf("b"), env);
    await a.createRequest(waiting("perm_req_decided"));
    await a.createRequest(waiting("perm_req_waits"));
    await a.createGrant(grant({ duration: "until-revoked" }));
    await a.updateRequest("perm_req_decided", { status: "expired" });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    const kept = async (days: number): Promise<string> => {
      clock.mockReturnValue(now + days * 24 * 60 * 60 * 1000);
      await b.createRequest(waiting(`perm_req_day_${days}`)); // any write, for any folder
      return readFileSync(ownPermissionGrantsPath(env), "utf8");
    };
    try {
      // Nothing the project says counts: not a request that is gone, nor its times.
      writeFileSync(storeOf("a"), '{"requests":[],"grants":[]}');
      expect(await kept(29)).toContain("perm_req_decided");
      const later = await kept(31);
      expect(later).not.toContain("perm_req_decided");
      expect(later).toContain("perm_req_waits");
      expect(later).toContain("perm_grant_1");
    } finally {
      clock.mockRestore();
    }
  });

  it("sees a request that changes while the approval is being saved", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    await store.upsertPendingRequest(() => waiting("perm_req_1"));
    const read = vi.spyOn(store, "getRequest").mockImplementationOnce(async () => {
      const changed = { ...waiting("perm_req_1"), arguments: { id: "ord-43" } };
      await new FilePermissionStore(storeOf("a")).createRequest(changed);
      return waiting("perm_req_1");
    });
    const controller = new PermissionController(store, noExpiry);
    await expect(controller.approve("perm_req_1")).rejects.toThrow(/no longer holds it as/);
    expect(read).toHaveBeenCalled();
    expect(await store.listGrants()).toEqual([]);
  });

  it("approves a request with a caller that a later run added, and one it has no record of", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    const controller = new PermissionController(store, noExpiry);
    await store.upsertPendingRequest(() => waiting("perm_req_1"));
    await store.upsertPendingRequest(([held]) => ({ ...held!, callers: [caller], updatedAt: AT }));
    const options = {
      reviewerId: "ada",
      reason: "ok",
      arguments: { id: "ord-1" },
      expiresAt: "2999-01-01T00:00:00.000Z",
      metadata: { note: "x" },
    };
    expect((await controller.approve("perm_req_1", options)).grants).toHaveLength(2);
    // Queued by an application's own FilePermissionStore, or by an earlier version.
    await new FilePermissionStore(storeOf("a")).createRequest(waiting("perm_req_app"));
    expect((await controller.approve("perm_req_app")).grants).toHaveLength(1);
  });

  it("rejects a changed request as any other", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    await store.createRequest(waiting("perm_req_1"));
    await new FilePermissionStore(storeOf("a")).updateRequest("perm_req_1", { callers: [caller] });
    const rejected = await new PermissionController(store, noExpiry).reject("perm_req_1");
    expect(rejected.request.status).toBe("rejected");
  });

  it("vouches for a grant before a waiting run can see it", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    let counted: boolean | undefined;
    const save = vi
      .spyOn(FilePermissionStore.prototype, "createGrant")
      .mockImplementation(async (input) => {
        counted = store.isOwn(input);
        return input;
      });
    await store.createGrant(grant());
    save.mockRestore();
    expect(counted).toBe(true);
  });

  it("keeps what another process noted just before this one got the lock", async () => {
    onLocked.run = () =>
      writeFileSync(
        ownPermissionGrantsPath(env),
        JSON.stringify({ version: 1, stores: { "/other/store.json": { perm_grant_other: "d" } } }),
      );
    await new OwnPermissionStore(storeOf("a"), env).createGrant(grant());
    const { stores } = JSON.parse(readFileSync(ownPermissionGrantsPath(env), "utf8"));
    expect(stores["/other/store.json"]).toEqual({ perm_grant_other: "d" });
    expect(Object.keys(stores)).toHaveLength(2);
  });

  it("uses no grant when the use cannot be noted in the Omega home", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    await store.createGrant(grant());
    // The file the next record is written to first is taken.
    mkdirSync(`${ownPermissionGrantsPath(env)}.tmp-${process.pid.toString(36)}`);
    expect(await consume(store)).toBeUndefined();
    expect(await active(store)).toMatchObject({ id: "perm_grant_1" }); // passed over, not used up
  });

  it("notes the use before the store is written, so a run stopped in between leaves nothing to use again", async () => {
    const store = new OwnPermissionStore(storeOf("a"), env);
    await store.createGrant(grant());
    let counted: boolean | undefined;
    // `match` is asked last before the store is written.
    const saving = vi
      .spyOn(FilePermissionStore.prototype, "consumePerCallGrant")
      .mockImplementation(async (input) => {
        const held = await active(store);
        expect(input.match?.(held, undefined)).toBe(true);
        counted = store.isOwn(held);
        throw new Error("stopped");
      });
    await expect(consume(store)).rejects.toThrow("stopped");
    saving.mockRestore();
    expect(counted).toBe(false);
    expect(await consume(store)).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("keeps its record private to the person", async () => {
    await new OwnPermissionStore(storeOf("a"), env).createGrant(grant());
    const file = ownPermissionGrantsPath(env);
    expect(existsSync(`${file}.lock`)).toBe(false);
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(readFileSync(file, "utf8")).not.toContain("ord-42"); // digests only
  });
});
