import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PermissionGrantRecord, RuntimeContext, ToolApprovalRequest } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OwnPermissionStore } from "./own-permission-grants.js";
import { createRunMcpApprovalHandler } from "./run-mcp.js";

const read = vi.hoisted((): string[] => []);
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    read.push(String(args[0]));
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  return { ...actual, readFileSync, default: { ...actual, readFileSync } };
});

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-grant-lookups-")));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const AT = "2026-12-01T00:00:00.000Z";
const grant = (n: number): PermissionGrantRecord => ({
  id: `perm_grant_${n}`,
  requestId: `perm_req_${n}`,
  status: "active",
  toolName: "orders_cancel",
  runId: "run",
  traceId: "trace",
  agentId: "agent",
  sessionId: "session",
  callId: "call",
  duration: n % 2 === 0 ? "until-revoked" : "per-call",
  permissions: [],
  argumentScope: "exact",
  arguments: { id: `ord-${n}` },
  grantedAt: AT,
  updatedAt: AT,
});

/** How often one call of `omega run --review` reads the digests, in a folder with `grants` grants for other calls. */
async function readsWith(grants: number): Promise<number> {
  vi.stubEnv("OMEGA_HOME", path.join(root, `home-${grants}`));
  const storePath = path.join(root, `folder-${grants}`, ".omega", "tool-permissions.json");
  const store = new OwnPermissionStore(storePath);
  for (let n = 0; n < grants; n += 1) await store.createGrant(grant(n));
  read.length = 0;
  const decide = createRunMcpApprovalHandler({
    storePath,
    trustAllowsAutoApprovals: () => true,
    stderr: () => undefined,
  });
  const decision = await decide(
    {
      id: "approval",
      toolName: "orders_cancel",
      callId: "call",
      arguments: { id: "ord-new" },
      reason: "x",
    } as ToolApprovalRequest,
    {
      agent: { id: "agent" },
      runId: "run",
      traceId: "trace",
      sessionId: "s",
    } as RuntimeContext,
  );
  expect(decision.approved).toBe(false);
  return read.filter((file) => file.endsWith("tool-permission-grants.json")).length;
}

it("reads the digests in the Omega home once for a lookup, not once for each grant", async () => {
  const few = await readsWith(2);
  expect(few).toBeGreaterThan(0);
  expect(await readsWith(40)).toBe(few);
});
