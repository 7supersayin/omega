import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { FilePermissionStore } from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { recordDirectoryTrustDecision } from "./chat/directory-trust.js";
import { OwnPermissionStore } from "./own-permission-grants.js";
import { setUpApprovalRun } from "./run-mcp-approval.test-helper.js";
import { MCP_APPROVAL_REJECTED, MCP_APPROVAL_REQUESTED, MCP_SERVER_GATED } from "./run-mcp.js";

describe("omega run CLI approval request flow for gated MCP tools", { timeout: 60_000 }, () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  const setUp = (options?: { trusted?: boolean; tool?: string }) => setUpApprovalRun(cleanups, options);

  it("keeps the no-request MCP_SERVER_GATED refusal path when review is not enabled", async () => {
    const f = await setUp();
    const res = await f.runCli([
      "run",
      "--spec",
      "omega.agent.json",
      "--backend",
      "localfake",
      "--input",
      "cancel it",
      "--events",
    ]);
    expect(res.code, res.stderr).toBe(0);
    expect(res.stderr).toContain(`[${MCP_SERVER_GATED}]`);
    expect(existsSync(f.permStore)).toBe(false);
    expect(existsSync(f.sideEffectFile)).toBe(false);
    const events = res.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(events.find((e) => e.type === "tool.finished")).toMatchObject({
      ok: false,
      reason: MCP_SERVER_GATED,
    });
  });

  it("creates a pending permission request with --permission-store and executes once approved via omega permissions approve", async () => {
    const f = await setUp();
    const first = await f.runCli([
      "run",
      "--spec",
      "omega.agent.json",
      "--backend",
      "localfake",
      "--input",
      "cancel it",
      "--permission-store",
      f.permStore,
      "--events",
    ]);
    expect(first.code, first.stderr).toBe(0);
    expect(first.stderr).toContain(`[${MCP_APPROVAL_REQUESTED}]`);
    expect(first.stderr).not.toContain(`[${MCP_SERVER_GATED}]`);
    expect(existsSync(f.sideEffectFile)).toBe(false);

    const requests = await new FilePermissionStore(f.permStore).listRequests({ status: "pending" });
    expect(requests).toHaveLength(1);
    const requestId = requests[0]!.id;
    expect(first.stderr).toContain(`omega permissions approve ${requestId}`);

    const firstEvents = first.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(firstEvents.some((e) => e.type === "approval.pending")).toBe(true);
    expect(firstEvents.some((e) => e.type === "approval.decided" && e.approved === false)).toBe(
      true,
    );
    expect(firstEvents.find((e) => e.type === "tool.finished")).toMatchObject({
      ok: false,
      reason: MCP_APPROVAL_REQUESTED,
      permission_request_id: requestId,
    });

    const approve = await f.runCli([
      "permissions",
      "approve",
      requestId,
      "--permission-store",
      f.permStore,
      "--reviewer",
      "qa-reviewer",
      "--json",
    ]);
    expect(approve.code, approve.stderr).toBe(0);

    const second = await f.runCli([
      "run",
      "--spec",
      "omega.agent.json",
      "--backend",
      "localfake",
      "--input",
      "cancel it",
      "--permission-store",
      f.permStore,
      "--events",
    ]);
    expect(second.code, second.stderr).toBe(0);
    expect(existsSync(f.sideEffectFile)).toBe(true);
    expect(await readFile(f.sideEffectFile, "utf8")).toBe("cancelled:ord-42");

    const secondEvents = second.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(secondEvents.some((e) => e.type === "approval.decided" && e.approved === true)).toBe(
      true,
    );
    const finished = secondEvents.find((e) => e.type === "tool.finished") as Record<
      string,
      unknown
    >;
    expect(finished.ok).toBe(true);
    expect(typeof finished.permission_grant_id).toBe("string");
  });

  it("supports live --approval-wait approval in a single omega run invocation", async () => {
    const f = await setUp();
    const proc = f.spawnCli([
      "run",
      "--spec",
      "omega.agent.json",
      "--backend",
      "localfake",
      "--input",
      "cancel it",
      "--permission-store",
      f.permStore,
      "--approval-wait",
      "15000",
      "--events",
    ]);

    let requestId: string | undefined;
    for (let i = 0; i < 200; i += 1) {
      const pending = await new FilePermissionStore(f.permStore)
        .listRequests({ status: "pending" })
        .catch(() => []);
      if (pending.length > 0) {
        requestId = pending[0]!.id;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(requestId).toBeDefined();

    const approve = await f.runCli([
      "permissions",
      "approve",
      requestId!,
      "--permission-store",
      f.permStore,
      "--reviewer",
      "live-approver",
    ]);
    expect(approve.code, approve.stderr).toBe(0);

    const res = await proc.done;
    expect(res.code, res.stderr).toBe(0);
    expect(existsSync(f.sideEffectFile)).toBe(true);
    expect(await readFile(f.sideEffectFile, "utf8")).toBe("cancelled:ord-42");
    const events = res.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(events.some((e) => e.type === "approval.decided" && e.approved === true)).toBe(true);
    expect(events.find((e) => e.type === "tool.finished")).toMatchObject({ ok: true });
  });

  it("reflects rejection in the run result and event record without executing the tool", async () => {
    const f = await setUp();
    const proc = f.spawnCli([
      "run",
      "--spec",
      "omega.agent.json",
      "--backend",
      "localfake",
      "--input",
      "cancel it",
      "--permission-store",
      f.permStore,
      "--approval-wait",
      "15000",
      "--events",
    ]);

    let requestId: string | undefined;
    for (let i = 0; i < 200; i += 1) {
      const pending = await new FilePermissionStore(f.permStore)
        .listRequests({ status: "pending" })
        .catch(() => []);
      if (pending.length > 0) {
        requestId = pending[0]!.id;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(requestId).toBeDefined();

    const reject = await f.runCli([
      "permissions",
      "reject",
      requestId!,
      "--permission-store",
      f.permStore,
      "--reviewer",
      "qa-reviewer",
      "--reason",
      "not authorized",
    ]);
    expect(reject.code, reject.stderr).toBe(0);

    const res = await proc.done;
    expect(res.code, res.stderr).toBe(0);
    expect(existsSync(f.sideEffectFile)).toBe(false);
    expect(res.stderr).toContain(`[${MCP_APPROVAL_REJECTED}]`);
    const events = res.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(events.some((e) => e.type === "approval.decided" && e.approved === false)).toBe(true);
    expect(events.find((e) => e.type === "tool.finished")).toMatchObject({
      ok: false,
      reason: MCP_APPROVAL_REJECTED,
      permission_request_id: requestId,
    });
    const stored = await new FilePermissionStore(f.permStore).getRequest(requestId!);
    expect(stored?.status).toBe("rejected");
  });

  it("preserves --trusted read-only execution without creating any permission request", async () => {
    const f = await setUp({ trusted: true, tool: "orders_lookup" });
    const res = await f.runCli([
      "run",
      "--spec",
      "omega.agent.json",
      "--backend",
      "localfake",
      "--input",
      "look it up",
      "--permission-store",
      f.permStore,
      "--events",
    ]);
    expect(res.code, res.stderr).toBe(0);
    expect(existsSync(f.permStore)).toBe(false);
    const events = res.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(events.find((e) => e.type === "tool.finished")).toMatchObject({ ok: true });
  });

  it("consumes a single approved per-call grant atomically so only one of two concurrent omega run processes executes the tool", async () => {
    const f = await setUp();
    const initial = await f.runCli([
      "run",
      "--spec",
      "omega.agent.json",
      "--backend",
      "localfake",
      "--input",
      "cancel it",
      "--permission-store",
      f.permStore,
      "--events",
    ]);
    expect(initial.code, initial.stderr).toBe(0);
    const pending = await new FilePermissionStore(f.permStore).listRequests({ status: "pending" });
    expect(pending).toHaveLength(1);
    const requestId = pending[0]!.id;

    const approve = await f.runCli([
      "permissions",
      "approve",
      requestId,
      "--permission-store",
      f.permStore,
      "--reviewer",
      "race-approver",
    ]);
    expect(approve.code, approve.stderr).toBe(0);

    const runArgs = [
      "run",
      "--spec",
      "omega.agent.json",
      "--backend",
      "localfake",
      "--input",
      "cancel it",
      "--permission-store",
      f.permStore,
      "--events",
    ];
    const [resA, resB] = await Promise.all([f.runCli(runArgs), f.runCli(runArgs)]);
    expect(resA.code, resA.stderr).toBe(0);
    expect(resB.code, resB.stderr).toBe(0);

    const parseEvents = (stdout: string) =>
      stdout
        .trim()
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    const finishedA = parseEvents(resA.stdout).find((e) => e.type === "tool.finished");
    const finishedB = parseEvents(resB.stdout).find((e) => e.type === "tool.finished");

    const succeeded = [finishedA, finishedB].filter((e) => e?.ok === true);
    const denied = [finishedA, finishedB].filter(
      (e) => e?.ok === false && e?.reason === MCP_APPROVAL_REQUESTED,
    );
    expect(succeeded).toHaveLength(1);
    expect(denied).toHaveLength(1);

    expect(existsSync(f.sideEffectLogFile)).toBe(true);
    const executions = (await readFile(f.sideEffectLogFile, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean);
    expect(executions).toEqual(["cancelled:ord-42"]);
  });

  it("withholds a standing grant while the directory is not trusted, and lets it cover the call once it is", async () => {
    const f = await setUp();
    const runArgs = [
      "run",
      "--spec",
      "omega.agent.json",
      "--backend",
      "localfake",
      "--input",
      "cancel it",
      "--permission-store",
      f.permStore,
      "--events",
    ];
    const first = await f.runCli(runArgs);
    expect(first.code, first.stderr).toBe(0);
    const [request] = await new FilePermissionStore(f.permStore).listRequests({ status: "pending" });
    expect(request).toBeDefined();
    const approve = await f.runCli([
      "permissions",
      "approve",
      request!.id,
      "--permission-store",
      f.permStore,
      "--reviewer",
      "qa-reviewer",
    ]);
    expect(approve.code, approve.stderr).toBe(0);
    // The one-shot grant, made standing: what a tool whose permissions last a session or until revoked leaves
    // behind when the person approves it here.
    const store = new OwnPermissionStore(f.permStore, f.env);
    const [oneShot] = await store.listGrants({ status: "active" });
    expect(oneShot?.duration).toBe("per-call");
    await store.updateGrant(oneShot!.id, { status: "revoked" });
    await store.createGrant({ ...oneShot!, id: `${oneShot!.id}-standing`, duration: "until-revoked" });

    // No trust decision yet: the directory is reduced, so the standing grant is withheld and the call is queued again.
    const reduced = await f.runCli(runArgs);
    expect(reduced.code, reduced.stderr).toBe(0);
    expect(existsSync(f.sideEffectFile)).toBe(false);
    expect(reduced.stderr).toContain(`[${MCP_APPROVAL_REQUESTED}]`);
    expect(reduced.stderr).toContain("A standing grant (until-revoked) covers it, but this directory is running REDUCED (directory trust)");

    recordDirectoryTrustDecision({ workspaceRoot: f.dir, decision: "trusted", sessionId: "run-mcp-trust", env: f.env });
    const trusted = await f.runCli(runArgs);
    expect(trusted.code, trusted.stderr).toBe(0);
    expect(await readFile(f.sideEffectFile, "utf8")).toBe("cancelled:ord-42");
  });
});
