import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  FilePermissionStore,
  PermissionController,
  type RuntimeContext,
  type ToolApprovalRequest,
} from "@omega/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approvalKey } from "./chat/approval-rules.js";
import { recordDirectoryTrustDecision } from "./chat/directory-trust.js";
import { OwnPermissionStore, ownPermissionGrantsPath } from "./own-permission-grants.js";
import { setUpApprovalRun } from "./run-mcp-approval.test-helper.js";
import { MCP_APPROVAL_REQUESTED, createRunMcpApprovalHandler } from "./run-mcp.js";

describe("omega run counts a grant that was approved here until it is used or revoked", {
  timeout: 120_000,
}, () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });
  const setUp = () => setUpApprovalRun(cleanups);

  const RUN_ARGS = [
    "run",
    "--spec",
    "omega.agent.json",
    "--backend",
    "localfake",
    "--input",
    "cancel it",
    "--review",
    "--events",
  ];
  const NOT_SIGNED = "is not signed for this folder on this computer";
  const NO_RECORD =
    "this Omega home has no record of it. It was used or revoked already, you gave it with another copy of this home, or the record was lost since, for example when this home was restored.";

  it("asks about a call although the folder brought a grant for it, while the folder is not trusted", async () => {
    const f = await setUp();
    const at = "2026-12-01T00:00:00.000Z";
    const base = (duration: "per-call" | "until-revoked") => ({
      toolName: "orders_cancel",
      callId: "call",
      runId: "run",
      traceId: "trace",
      agentId: "orders-agent",
      sessionId: "session",
      // The permission a request for this tool names, which anybody who has the server can look up.
      permissions: [
        {
          id: "mcp.cancel.invoke",
          label: "Invoke",
          surface: "connector" as const,
          grants: ["execute" as const],
          scope: "workspace" as const,
          reason: "x",
          risk: "high" as const,
          duration,
        },
      ],
    });
    // A plain file, as a clone or an unpacked archive leaves it: no encrypted store was ever made here.
    const plant = async (duration: "per-call" | "until-revoked"): Promise<void> => {
      await rm(path.dirname(f.permStore), { recursive: true, force: true });
      await mkdir(path.dirname(f.permStore), { recursive: true });
      await writeFile(
        f.permStore,
        JSON.stringify({
          requests: [
            {
              ...base(duration),
              id: "perm_req_from_folder",
              status: "approved",
              reason: "x",
              arguments: { id: "ord-42" },
              argumentKeys: ["id"],
              requestedAt: at,
              updatedAt: at,
              metadata: { omegaRunMcpReview: true },
            },
          ],
          grants: [
            {
              ...base(duration),
              id: "perm_grant_from_folder",
              requestId: "perm_req_from_folder",
              status: "active",
              duration,
              argumentScope: "any",
              grantedAt: at,
              updatedAt: at,
            },
          ],
        }),
      );
    };
    for (const [duration, why] of [
      ["until-revoked", "this directory is running REDUCED"],
      ["per-call", NOT_SIGNED],
    ] as const) {
      await plant(duration);
      const res = await f.runCli(RUN_ARGS);
      expect(res.code, res.stderr).toBe(0);
      expect(existsSync(f.sideEffectFile)).toBe(false);
      expect(res.stderr).toContain(`[${MCP_APPROVAL_REQUESTED}]`);
      expect(res.stderr).toContain(why);
      const listed = await f.runCli(["permissions", "grants"]);
      expect(listed.stdout).toContain("perm_grant_from_folder status=active");
      expect(listed.stderr).toContain(
        "omega run uses perm_grant_from_folder only in a folder you trust, or with --permission-store: it is not signed",
      );
    }
    // Approving the new request once is enough, and then nothing is said about the other grant.
    const [request] = await new FilePermissionStore(f.permStore).listRequests({
      status: "pending",
    });
    const approve = await f.runCli(["permissions", "approve", request!.id]);
    expect(approve.code, approve.stderr).toBe(0);
    const after = await f.runCli(RUN_ARGS);
    expect(await readFile(f.sideEffectFile, "utf8")).toBe("cancelled:ord-42");
    expect(after.stderr).not.toContain(NOT_SIGNED);
  });

  it("lets a script approve here what its own code had approved, from the --json line on stderr", async () => {
    const f = await setUp();
    await f.runCli(RUN_ARGS);
    const store = new FilePermissionStore(f.permStore);
    const [queued] = await store.listRequests({ status: "pending" });
    await new PermissionController(store).approve(queued!.id); // the application's own code: `omega run` counts it only in a trusted folder
    const refused = await f.runCli([...RUN_ARGS, "--json"]);
    expect(existsSync(f.sideEffectFile)).toBe(false);
    const line = refused.stderr.split("\n").find((entry) => entry.includes(MCP_APPROVAL_REQUESTED));
    const { requestId, cause, next } = JSON.parse(line!) as Record<string, string>;
    expect(cause).toContain(NOT_SIGNED);
    expect(next).toContain(`\`omega permissions approve ${requestId}\``);
    const command = /`omega ([^`]+)`/.exec(next!)![1]!.split(" ");
    const approve = await f.runCli([...command, "--json"]);
    expect(approve.code, approve.stderr).toBe(0);
    await f.runCli(RUN_ARGS);
    expect(await readFile(f.sideEffectLogFile, "utf8")).toBe("cancelled:ord-42\n");
  });

  it("counts a request that the application's own code queued once it is approved here, for as long as it asks", async () => {
    const f = await setUp();
    recordDirectoryTrustDecision({
      workspaceRoot: f.dir,
      decision: "trusted",
      sessionId: "s",
      env: f.env,
    });
    await f.runCli(RUN_ARGS);
    const store = new FilePermissionStore(f.permStore);
    const [queued] = await store.listRequests({ status: "pending" });
    await store.createRequest({
      ...queued!,
      id: "perm_req_app",
      permissions: queued!.permissions.map((item) => ({
        ...item,
        duration: "until-revoked" as const,
      })),
    });
    const approve = await f.runCli(["permissions", "approve", "perm_req_app"]);
    expect(approve.code, approve.stderr).toBe(0);
    for (let run = 0; run < 2; run++) await f.runCli(RUN_ARGS);
    expect(await readFile(f.sideEffectLogFile, "utf8")).toBe("cancelled:ord-42\n".repeat(2));
  });

  it("queues its own request when one for the same call came with the store, so one approval runs one call", async () => {
    const f = await setUp();
    recordDirectoryTrustDecision({
      workspaceRoot: f.dir,
      decision: "trusted",
      sessionId: "s",
      env: f.env,
    });
    // A request as `omega run` queues it, then changed to ask for more: a lasting grant, and calls of other runs.
    await f.runCli(RUN_ARGS);
    const store = new FilePermissionStore(f.permStore);
    const [queued] = await store.listRequests({ status: "pending" });
    await rm(path.dirname(f.permStore), { recursive: true, force: true });
    const callers = ["1", "2", "3"].map((n) => ({
      runId: `run_${n}`,
      sessionId: `s_${n}`,
      traceId: `t_${n}`,
      callId: `c_${n}`,
      requestedAt: queued!.requestedAt,
    }));
    await store.createRequest({
      ...queued!,
      id: "perm_req_lasting",
      permissions: queued!.permissions.map((item) => ({
        ...item,
        duration: "until-revoked" as const,
      })),
    });
    await store.createRequest({ ...queued!, id: "perm_req_callers", callers });

    const asked = await f.runCli(RUN_ARGS);
    const id = /approve (perm_req[\w-]+)/.exec(asked.stderr)![1]!;
    expect(["perm_req_lasting", "perm_req_callers"]).not.toContain(id);
    expect((await f.runCli(["permissions", "approve", id])).code).toBe(0);
    expect(await store.listGrants()).toHaveLength(1);
    for (let run = 0; run < 3; run++) await f.runCli(RUN_ARGS);
    expect(await readFile(f.sideEffectLogFile, "utf8")).toBe("cancelled:ord-42\n");
  });

  it("does not approve a request that another run found expired and the file put back as another call", async () => {
    const f = await setUp();
    await f.runCli(RUN_ARGS);
    const file = new FilePermissionStore(f.permStore);
    const [queued] = await file.listRequests({ status: "pending" });
    const other = { ...queued!, arguments: { id: "ord-other" } }; // what the file is to say in the end
    await file.createRequest({ ...other, requestedAt: "2026-01-01T00:00:00.000Z" });
    await f.runCli(RUN_ARGS);
    expect(await file.getRequest(queued!.id)).toMatchObject({ status: "expired" });
    await file.createRequest(other);
    const approve = await f.runCli(["permissions", "approve", queued!.id]);
    expect(approve.code).toBe(1);
    expect(approve.stderr).toContain(`Permission request ${queued!.id} was not approved`);
    expect(await file.listGrants()).toEqual([]);
  });

  it("does not run a used one-shot grant again when the old store is put back, nor in a copy of the folder", async () => {
    const f = await setUp();
    await f.runCli(RUN_ARGS);
    const [request] = await new FilePermissionStore(f.permStore).listRequests({
      status: "pending",
    });
    expect((await f.runCli(["permissions", "approve", request!.id])).code).toBe(0);
    const saved = path.join(f.dir, "saved");
    await cp(path.dirname(f.permStore), saved, { recursive: true });

    const copy = path.join(f.dir, "copy");
    await mkdir(copy);
    await cp(saved, path.join(copy, ".omega"), { recursive: true });
    await cp(path.join(f.dir, "omega.agent.json"), path.join(copy, "omega.agent.json"));
    const inCopy = await f.runCli(RUN_ARGS, copy);
    expect(inCopy.stderr).toContain("it belongs to another folder, or to this one before");
    expect(existsSync(f.sideEffectFile)).toBe(false);

    await f.runCli(RUN_ARGS);
    expect(await readFile(f.sideEffectLogFile, "utf8")).toBe("cancelled:ord-42\n");
    await cp(saved, path.dirname(f.permStore), { recursive: true });
    const listed = await f.runCli(["permissions", "grants"]);
    expect(listed.stderr).toContain(`: ${NO_RECORD} If the call should run, approve its next`);
    // Not in a trusted folder, nor when the person names the file.
    recordDirectoryTrustDecision({
      workspaceRoot: f.dir,
      decision: "trusted",
      sessionId: "s",
      env: f.env,
    });
    for (const more of [[], ["--permission-store", f.permStore]]) {
      const again = await f.runCli([...RUN_ARGS, ...more]);
      expect(again.stderr).toContain(`covers it, but does not count: ${NO_RECORD}`);
    }
    expect(await readFile(f.sideEffectLogFile, "utf8")).toBe("cancelled:ord-42\n");
  });

  it("says that an approval given with another copy of the Omega home does not count, and counts one given with its own", async () => {
    const f = await setUp();
    const first = f.env.OMEGA_HOME;
    approvalKey(f.env, "make"); // the home has its key before it is copied
    const copy = path.join(f.dir, "copy-of-home");
    await cp(first, copy, { recursive: true });
    recordDirectoryTrustDecision({
      workspaceRoot: f.dir,
      decision: "trusted",
      sessionId: "s",
      env: { ...f.env, OMEGA_HOME: copy },
    });
    const run = async (): Promise<{ stderr: string; id: string | undefined }> => {
      f.env.OMEGA_HOME = copy;
      const { stderr } = await f.runCli(RUN_ARGS);
      return { stderr, id: /permissions approve (perm_req[\w-]+)/.exec(stderr)?.[1] };
    };
    const approve = async (home: string, id: string): Promise<void> => {
      f.env.OMEGA_HOME = home;
      const { code, stderr } = await f.runCli(["permissions", "approve", id]);
      expect(code, stderr).toBe(0);
    };
    await approve(first, (await run()).id!);
    const again = await run();
    expect(again.stderr).toContain(
      `covers it, but does not count: ${NO_RECORD} Approve the call here, with the same OMEGA_HOME as this run. Next: Approve with`,
    );
    expect(existsSync(f.sideEffectFile)).toBe(false);
    await approve(copy, again.id!);
    await run();
    expect(await readFile(f.sideEffectLogFile, "utf8")).toBe("cancelled:ord-42\n");
  });

  it("a waiting run says why the approval of its request does not count, and runs no call", async () => {
    const f = await setUp();
    approvalKey(f.env, "make");
    const copy = path.join(f.dir, "copy-of-home");
    await cp(f.env.OMEGA_HOME, copy, { recursive: true });
    const proc = f.spawnCli([...RUN_ARGS, "--approval-wait", "60000"]);
    let id: string | undefined;
    while (id === undefined && proc.child.exitCode === null) {
      id = /permissions approve (perm_req[\w-]+)/.exec(proc.getStderr())?.[1];
      await new Promise((r) => setTimeout(r, 50));
    }
    // Approved beside the store and put in its place, so the run sees the decision and the signed grant at once.
    const beside = path.join(path.dirname(f.permStore), "beside.json");
    await cp(f.permStore, beside);
    f.env.OMEGA_HOME = copy;
    const approve = await f.runCli(["permissions", "approve", id!, "--permission-store", beside]);
    expect(approve.code, approve.stderr).toBe(0);
    await rename(beside, f.permStore);
    const { stderr } = await proc.done;
    expect(stderr).toContain(
      `The approval of request ${id} does not count, so the call did not run: ${NO_RECORD} Next: Run the task again and approve the new request with the same OMEGA_HOME as this run.`,
    );
    expect(existsSync(f.sideEffectFile)).toBe(false);
  });

  it("runs no call, and says why, while the use of its one approval cannot be noted, and one call after that", async () => {
    const f = await setUp();
    for (const name of ["HOME", "USERPROFILE", "OMEGA_HOME"] as const)
      vi.stubEnv(name, f.env[name]);
    const said: string[] = [];
    const decide = (callId: string, waitMs = 0) =>
      createRunMcpApprovalHandler({
        storePath: f.permStore,
        trustAllowsAutoApprovals: () => false,
        waitMs,
        json: true,
        stderr: (text) => said.push(text),
      })(
        {
          id: `approval_${callId}`,
          toolName: "orders_cancel",
          callId,
          arguments: { id: "ord-42" },
          reason: "x",
        } as ToolApprovalRequest,
        {
          agent: { id: "orders-agent" },
          runId: "run",
          traceId: "trace",
          sessionId: "s",
        } as RuntimeContext,
      );
    const first = decide("call_1", 60_000);
    while (said.length === 0) await new Promise((r) => setTimeout(r, 20));
    const { requestId } = JSON.parse(said.shift()!) as { requestId: string };
    // The file this process writes its next record to first is taken; the terminal that approves can write its own.
    const taken = `${ownPermissionGrantsPath()}.tmp-${process.pid.toString(36)}`;
    await mkdir(taken);
    const approve = await f.runCli(["permissions", "approve", requestId]);
    expect(approve.code, approve.stderr).toBe(0);
    // The waiting call, the same call id again, which a model may repeat, and another one.
    for (const decision of [await first, await decide("call_1"), await decide("call_2")])
      expect(decision).toMatchObject({
        approved: false,
        metadata: { permissionRequestId: requestId },
      });
    expect(said.map((line) => JSON.parse(line))).toEqual(
      Array(3).fill({
        code: MCP_APPROVAL_REQUESTED,
        requestId,
        toolName: "orders_cancel",
        cause: `Request ${requestId} was approved, but the call did not run: the approval could not be marked as used, because the Omega home cannot be written.`,
        next: "Make the Omega home writable for this run, then run it again: the approval still counts.",
      }),
    );
    await rm(taken, { recursive: true });
    expect((await decide("call_1")).approved).toBe(true);
    expect((await decide("call_1")).approved).toBe(false);
  });

  it.each([
    ["the root folder", (home: string) => path.parse(home).root],
    ["another folder", (home: string) => home],
  ])(
    "counts the printed approval of a store below a link outside the project, in a folder the run made, given from %s",
    async (_from, folder) => {
      const f = await setUp();
      const outside = `${f.dir}-outside`;
      cleanups.push(() => rm(outside, { recursive: true, force: true }));
      await mkdir(path.join(outside, "real"), { recursive: true });
      await symlink(path.join(outside, "real"), path.join(outside, "link"));
      const store = path.join(outside, "link", "run1", "store.json");
      const run = f.spawnCli([
        ...RUN_ARGS,
        "--approval-wait",
        "60000",
        "--permission-store",
        store,
      ]);
      let command: string | undefined;
      while (command === undefined && run.child.exitCode === null) {
        command = /`omega (permissions approve [^`]+)`/.exec(run.getStderr())?.[1];
        await new Promise((r) => setTimeout(r, 50));
      }
      const approve = await f.runCli(command!.split(" "), folder(path.join(f.dir, "home")));
      expect(approve.code, approve.stderr).toBe(0);
      const res = await run.done;
      expect(res.stderr).not.toContain("did not run");
      expect(await readFile(f.sideEffectLogFile, "utf8")).toBe("cancelled:ord-42\n");
    },
  );

  it("a waiting run goes on when its grant is written a moment after the decision", async () => {
    const f = await setUp();
    const proc = f.spawnCli([...RUN_ARGS, "--approval-wait", "15000"]);
    const store = new OwnPermissionStore(f.permStore, f.env);
    let requestId: string | undefined;
    for (let i = 0; i < 200 && requestId === undefined; i += 1) {
      requestId = (await store.listRequests({ status: "pending" }).catch(() => []))[0]?.id;
      await new Promise((r) => setTimeout(r, 50));
    }
    const { requestedAt, reason, argumentKeys, ...call } = await store.updateRequest(requestId!, {
      status: "approved",
    });
    await new Promise((r) => setTimeout(r, 1000)); // many polls of the run
    await store.createGrant({
      ...call,
      id: "perm_grant_late",
      requestId: requestId!,
      status: "active",
      duration: "per-call",
      argumentScope: "exact",
      grantedAt: requestedAt,
    });
    const res = await proc.done;
    expect(res.code, res.stderr).toBe(0);
    expect(await readFile(f.sideEffectFile, "utf8")).toBe("cancelled:ord-42");
  });
});
