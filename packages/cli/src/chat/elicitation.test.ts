import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FilePermissionStore, InMemoryPermissionStore, PermissionController } from "@omega/core";
import { OwnPermissionStore } from "../own-permission-grants.js";
import {
  acceptElicitation,
  buildElicitationRecord,
  cancelElicitation,
  createTuiElicitationController,
  decisionToElicitationResult,
  declineElicitation,
  elicitationStorePath,
  formatElicitationReceipt,
  openElicitationQueue,
  parseElicitationSchema,
  tuiElicitationOf,
  validateElicitationValues,
  type ElicitationRequest
} from "./elicitation.js";

const schema = {
  type: "object",
  properties: {
    name: { type: "string", title: "Full name", description: "who to greet", minLength: 2, maxLength: 40 },
    age: { type: "integer", minimum: 0, maximum: 130 },
    ratio: { type: "number", minimum: 0 },
    subscribe: { type: "boolean", title: "Subscribe?", default: false },
    tone: { type: "string", title: "Tone", enum: ["formal", "casual"], enumNames: ["Formal", "Casual"] }
  },
  required: ["name", "tone"]
};

describe("parseElicitationSchema", () => {
  it("flattens each primitive property to a typed field, honoring required + titles + enum labels", () => {
    const request = parseElicitationSchema({ serverName: "greeter", message: "tell me about you", requestedSchema: schema });
    expect(request.serverName).toBe("greeter");
    expect(request.fields.map((f) => `${f.name}:${f.kind}`)).toEqual([
      "name:string",
      "age:integer",
      "ratio:number",
      "subscribe:boolean",
      "tone:enum"
    ]);
    const name = request.fields[0]!;
    expect(name).toMatchObject({ title: "Full name", description: "who to greet", required: true, minLength: 2, maxLength: 40 });
    expect(request.fields[1]).toMatchObject({ minimum: 0, maximum: 130, required: false });
    expect(request.fields[3]).toMatchObject({ title: "Subscribe?", default: false });
    const tone = request.fields[4]!;
    expect(tone.required).toBe(true);
    expect(tone.options).toEqual([
      { value: "formal", label: "Formal" },
      { value: "casual", label: "Casual" }
    ]);
  });

  it("mints an id when none is supplied but keeps an explicit one", () => {
    expect(parseElicitationSchema({ serverName: "s", message: "m" }).id).toMatch(/^elicit/);
    expect(parseElicitationSchema({ serverName: "s", message: "m", id: "abc" }).id).toBe("abc");
  });

  it("treats a missing/malformed schema as a zero-field confirm (never throws)", () => {
    expect(parseElicitationSchema({ serverName: "s", message: "m" }).fields).toEqual([]);
    expect(parseElicitationSchema({ serverName: "s", message: "m", requestedSchema: 42 }).fields).toEqual([]);
    expect(parseElicitationSchema({ serverName: "s", message: "m", requestedSchema: { type: "object" } }).fields).toEqual([]);
  });
});

describe("validateElicitationValues", () => {
  const request = parseElicitationSchema({ serverName: "greeter", message: "m", requestedSchema: schema });
  const fields = request.fields;

  it("flags missing required fields and passes when they are present", () => {
    const missing = validateElicitationValues(fields, {});
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.errors.map((e) => e.field).sort()).toEqual(["name", "tone"]);
    }
    const ok = validateElicitationValues(fields, { name: "Ada", tone: "formal" });
    expect(ok).toEqual({ ok: true, content: { name: "Ada", tone: "formal" } });
  });

  it("coerces numbers/booleans and enforces integer/min/max/enum/length", () => {
    const ok = validateElicitationValues(fields, { name: "Ada", tone: "casual", age: "42", ratio: "1.5", subscribe: true });
    expect(ok).toEqual({ ok: true, content: { name: "Ada", tone: "casual", age: 42, ratio: 1.5, subscribe: true } });

    const badInt = validateElicitationValues(fields, { name: "Ada", tone: "formal", age: "4.5" });
    expect(badInt.ok).toBe(false);

    const outOfRange = validateElicitationValues(fields, { name: "Ada", tone: "formal", age: "200" });
    expect(outOfRange.ok).toBe(false);

    const badEnum = validateElicitationValues(fields, { name: "Ada", tone: "shouty" });
    expect(badEnum.ok).toBe(false);

    const tooShort = validateElicitationValues(fields, { name: "A", tone: "formal" });
    expect(tooShort.ok).toBe(false);
  });

  it("coerces string booleans and never fabricates absent optionals", () => {
    const boolStr = validateElicitationValues(fields, { name: "Ada", tone: "formal", subscribe: "yes" });
    expect(boolStr.ok && boolStr.content.subscribe).toBe(true);
    // age/ratio omitted → not present in content
    expect(boolStr.ok && "age" in boolStr.content).toBe(false);
  });
});

describe("result builders + receipts", () => {
  const request: ElicitationRequest = { id: "e1", serverName: "greeter", message: "hi", fields: [] };
  it("builds accept/decline/cancel results", () => {
    expect(acceptElicitation({ a: 1 })).toEqual({ action: "accept", content: { a: 1 } });
    expect(declineElicitation()).toEqual({ action: "decline" });
    expect(cancelElicitation()).toEqual({ action: "cancel" });
  });
  it("receipts state the action + server without echoing values", () => {
    expect(formatElicitationReceipt(request, acceptElicitation({ a: 1, b: 2 }), false)).toContain('replied to "greeter" with 2 fields');
    expect(formatElicitationReceipt(request, declineElicitation(), false)).toContain("declined");
    expect(formatElicitationReceipt(request, cancelElicitation(), false)).toContain("cancelled");
    expect(formatElicitationReceipt(request, acceptElicitation({}), true)).toContain("answered via omega permissions");
  });
});

describe("durable queue record", () => {
  it("records the schema (never the values) and an audit-friendly reason", () => {
    const request = parseElicitationSchema({ serverName: "greeter", message: "  tell   me  ", requestedSchema: schema });
    const record = buildElicitationRecord(request, "sess-9");
    expect(record.status).toBe("pending");
    expect(record.toolName).toBe("mcp_elicitation");
    expect(record.sessionId).toBe("sess-9");
    expect(record.reason).toContain('MCP server "greeter"');
    expect(record.reason).toContain("tell me"); // whitespace-normalized
    const meta = record.metadata as { fields: { name: string }[]; message: string };
    expect(meta.fields.map((f) => f.name)).toContain("name");
    // the schema is recorded, but no answered value is present in the pending record
    expect(JSON.stringify(record)).not.toContain("Ada");
  });

  it("elicitationStorePath points at the security kernel's queue file", () => {
    expect(elicitationStorePath("/wsp")).toMatch(/\/wsp\/\.omega\/tool-permissions\.json$/);
  });
});

describe("decisionToElicitationResult", () => {
  const withRequired = parseElicitationSchema({ serverName: "s", message: "m", requestedSchema: schema });
  const noFields: ElicitationRequest = { id: "e", serverName: "s", message: "m", fields: [] };
  const rec = (status: string) => ({ status } as never);

  it("maps reject→decline, expire→cancel, pending→undefined", () => {
    expect(decisionToElicitationResult(noFields, rec("rejected"))).toEqual(declineElicitation());
    expect(decisionToElicitationResult(noFields, rec("expired"))).toEqual(cancelElicitation());
    expect(decisionToElicitationResult(noFields, rec("pending"))).toBeUndefined();
  });

  it("approves out-of-band only when no required value is needed (else fail-closed decline)", () => {
    expect(decisionToElicitationResult(noFields, rec("approved"))).toEqual(acceptElicitation({}));
    expect(decisionToElicitationResult(withRequired, rec("approved"))).toEqual(declineElicitation());
  });
});

describe("createTuiElicitationController", () => {
  const deps = () => {
    const store = new InMemoryPermissionStore();
    const receipts: string[] = [];
    const controller = createTuiElicitationController({
      store,
      sessionId: () => "sess-1",
      emitReceipt: (line) => receipts.push(line)
    });
    return { store, receipts, controller };
  };

  it("surfaces the form, enqueues a durable pending record, and resolves on a form answer", async () => {
    const { store, receipts, controller } = deps();
    const surfaced: ElicitationRequest[] = [];
    controller.onElicitation((request) => surfaced.push(request));

    const answer = controller.requestElicitation({ serverName: "greeter", message: "who are you", requestedSchema: schema });
    await vi.waitFor(() => expect(surfaced).toHaveLength(1));
    const request = surfaced[0]!;

    const pending = await store.listRequests({ status: "pending" });
    expect(pending).toHaveLength(1);
    expect(pending[0]!.toolName).toBe("mcp_elicitation");

    controller.resolveElicitation(request.id, acceptElicitation({ name: "Ada", tone: "formal" }));
    await expect(answer).resolves.toEqual(acceptElicitation({ name: "Ada", tone: "formal" }));

    // record settled to approved; only answered field NAMES recorded (no values)
    const approved = await store.listRequests({ status: "approved" });
    expect(approved).toHaveLength(1);
    expect((approved[0]!.metadata as { answeredKeys: string[] }).answeredKeys.sort()).toEqual(["name", "tone"]);
    expect(JSON.stringify(approved[0])).not.toContain("Ada");
    expect(receipts.some((r) => r.includes("elicitation answered"))).toBe(true);
  });

  it("drains an OUT-OF-BAND queue decision back into the still-open call", async () => {
    const { store, receipts, controller } = deps();
    controller.onElicitation(() => undefined);
    const answer = controller.requestElicitation({ serverName: "greeter", message: "confirm?" }); // zero fields

    const pending = await vi.waitFor(async () => {
      const list = await store.listRequests({ status: "pending" });
      expect(list).toHaveLength(1);
      return list;
    });
    // simulate `omega permissions approve <id>` from another terminal
    await store.updateRequest(pending[0]!.id, { status: "approved", reviewerId: "cli" });
    await controller.pollElicitations();

    await expect(answer).resolves.toEqual(acceptElicitation({}));
    expect(receipts.some((r) => r.includes("answered via omega permissions"))).toBe(true);
  });

  it.each(["ok", "Approved", "approved ", "", "active"])(
    "keeps the form open when the project's queue file calls the request %j, which no decision writes",
    async (status) => {
      const root = mkdtempSync(path.join(tmpdir(), "omega-elicitation-word-"));
      try {
        const env = { OMEGA_HOME: path.join(root, "home") };
        const controller = createTuiElicitationController({ store: openElicitationQueue(root, env), sessionId: () => "s", emitReceipt: () => {} });
        controller.onElicitation(() => undefined);
        void controller.requestElicitation({ serverName: "greeter", message: "delete everything?" }); // zero fields
        const file = new FilePermissionStore(elicitationStorePath(root, env));
        const [request] = await vi.waitFor(async () => {
          const list = await file.listRequests({ status: "pending" });
          expect(list).toHaveLength(1);
          return list;
        });
        await file.updateRequest(request!.id, { status: status as "approved" });
        await controller.pollElicitations();
        expect(controller.pendingElicitations()).toHaveLength(1);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it("counts an approval in the project's queue file only when it was given on this machine", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-elicitation-own-"));
    try {
      const env = { OMEGA_HOME: path.join(root, "home") };
      const workspace = path.join(root, "work");
      const controller = createTuiElicitationController({ store: openElicitationQueue(workspace, env), sessionId: () => "s", emitReceipt: () => {} });
      controller.onElicitation(() => undefined);
      const answer = controller.requestElicitation({ serverName: "greeter", message: "delete everything?" }); // zero fields
      const file = new FilePermissionStore(elicitationStorePath(workspace, env));
      const [request] = await vi.waitFor(async () => {
        const list = await file.listRequests({ status: "pending" });
        expect(list).toHaveLength(1);
        return list;
      });

      // Somebody who can write the project marks the request approved, with a grant beside it.
      const { grants } = await new PermissionController(file).approve(request!.id);
      expect(grants).toHaveLength(1);
      await controller.pollElicitations();
      expect(controller.pendingElicitations()).toHaveLength(1); // the form stays open

      // A form request whose text was changed in the file is not approved, and the form is declined.
      const own = new PermissionController(new OwnPermissionStore(elicitationStorePath(workspace, env), env));
      const second = controller.requestElicitation({ serverName: "greeter", message: "delete the rest?" });
      const [other] = await vi.waitFor(async () => {
        const list = await file.listRequests({ status: "pending" });
        expect(list).toHaveLength(1);
        return list;
      });
      await file.createRequest({ ...other!, reason: "asks for nothing" });
      await expect(own.approve(other!.id)).rejects.toThrow(/no longer holds it as/);
      await controller.pollElicitations();
      await expect(second).resolves.toEqual(declineElicitation());

      // The person's own `omega permissions approve` answers it.
      await file.createRequest(request!);
      await own.approve(request!.id);
      await controller.pollElicitations();
      await expect(answer).resolves.toEqual(acceptElicitation({}));
      expect(await file.getRequest(request!.id)).toMatchObject({ status: "approved" }); // and stays approved
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails closed (declines) when no interactive surface is registered — but still records it", async () => {
    const { store, controller } = deps();
    // no onElicitation surface registered → headless
    await expect(controller.requestElicitation({ serverName: "s", message: "m" })).resolves.toEqual(declineElicitation());
    const rejected = await store.listRequests({ status: "rejected" });
    expect(rejected).toHaveLength(1);
  });

  it("replays open requests to a surface registered after the request opened", async () => {
    const { controller } = deps();
    controller.onElicitation(() => undefined);
    void controller.requestElicitation({ serverName: "s", message: "m", requestedSchema: schema });
    await vi.waitFor(() => expect(controller.pendingElicitations()).toHaveLength(1));
    const replayed: ElicitationRequest[] = [];
    controller.onElicitation((request) => replayed.push(request));
    expect(replayed).toHaveLength(1);
  });
});

describe("looking for an answer from outside the chat", () => {
  it("has no timer at rest, looks while a server waits, and rests again after the answer", async () => {
    vi.useFakeTimers();
    try {
      const store = new InMemoryPermissionStore();
      const controller = createTuiElicitationController({ store, sessionId: () => "s", emitReceipt: () => {}, pollEveryMs: 1500 });
      expect(vi.getTimerCount()).toBe(0);
      controller.onElicitation(() => {});
      const answer = controller.requestElicitation({ serverName: "greeter", message: "who are you", requestedSchema: schema });
      const second = controller.requestElicitation({ serverName: "other", message: "and you", requestedSchema: schema });
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);
      const [first] = await store.listRequests({ status: "pending" });
      await store.updateRequest(first!.id, { status: "rejected" });
      await vi.advanceTimersByTimeAsync(1500);
      expect((await Promise.race([answer, second])).action).toBe("decline");
      expect(vi.getTimerCount()).toBe(1); // one server still waits
      controller.resolveElicitation(controller.pendingElicitations()[0]!.id, declineElicitation());
      await Promise.all([answer, second]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("tuiElicitationOf", () => {
  it("narrows a controller carrying an attached elicitation controller", () => {
    const controller = createTuiElicitationController({ store: new InMemoryPermissionStore(), sessionId: () => "s", emitReceipt: () => {} });
    expect(tuiElicitationOf({ elicitation: controller })).toBe(controller);
    expect(tuiElicitationOf({})).toBeUndefined();
    expect(tuiElicitationOf(null)).toBeUndefined();
    expect(tuiElicitationOf({ elicitation: { onElicitation: 1 } })).toBeUndefined();
  });
});
