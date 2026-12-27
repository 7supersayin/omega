import { parseStudioBulkCancelRequest, runControlRecord, STUDIO_RECEIPT_HEADER, StudioProtocolError, type RunControlAffected, type RunControlSkipped, type StudioBulkCancelControlResult } from "@omega/studio-protocol";
import { parseJsonBody, readBody } from "../http/body.js";
import type { StudioRouteContext } from "../routes/route.js";
import { threadFromState } from "../threads/run-start.js";
import { listRunItems, readRunView } from "../threads/run-views.js";
import { cancelStudioRunWith } from "./cancel.js";
import { studioReceiptActor, studioRunRecordActor } from "../receipts/receipt-actor.js";
import { cancelAffected, keepRunControl, runScopeRecord, studioRunControlActorOf } from "./run-control.js";

const ended = (status: unknown) => status === "succeeded" || status === "failed" || status === "refused" || status === "cancelled";
/** Validate and resolve the complete selection before the first cancel; cancellation failures are not transactional. */
export async function cancelRuns(context: StudioRouteContext): Promise<void> {
  const { state } = context;
  const raw = await readBody(context.req, state.maxBodyBytes);
  let value: unknown;
  try { value = parseJsonBody(raw); }
  catch { throw new StudioProtocolError("invalid_request", "request body must be valid JSON", 400, { path: "$" }); }
  const body = parseStudioBulkCancelRequest(value);
  // Run control: the actor is the authenticated identity; a body actor is dropped (and logged once).
  if (value !== null && typeof value === "object" && (Object.hasOwn(value, "actor") || Object.hasOwn(value, "by"))) {
    console.warn("run_control_body_actor_ignored", { operationId: "cancelRuns" });
  }
  const actor = studioRunControlActorOf(context), reason = body.reason;
  let ids: readonly string[];
  if ("runIds" in body) ids = body.runIds;
  else {
    threadFromState(state, body.threadId);
    // Only the ids are answered: no run here names a tracing project.
    ids = (await listRunItems(state, body.threadId, undefined, undefined, "none")).filter(run =>
      (body.status !== "running" && run.status === "queued") || (body.status !== "pending" && run.status === "running")).map(run => run.id);
  }
  // In particular, an unknown id after an owned busy id must not partially cancel the batch.
  await Promise.all(ids.map(id => readRunView(state, id, "public", "row")));
  const affected = new Map<string, RunControlAffected>(), why = new Map<string, RunControlSkipped>(), failed = new Map<string, unknown>(), receipts = new Map<string, string>();
  const by = studioReceiptActor(context);
  const stop = async (id: string, from: string): Promise<void> => {
    try {
      const run = await cancelStudioRunWith(state, id, body.action, undefined, undefined,
        { stoppedBy: { actor: studioRunRecordActor(by) }, asker: { by, ...(reason === undefined ? {} : { reason }) } });
      // Each cancelled run keeps its own control and its receipt carries its own record (scope run).
      const at = state.devStore.clock().toISOString();
      const own = runScopeRecord(id, "cancel", actor, reason, at, { status: "applied", affected: [cancelAffected(id, from)] });
      keepRunControl(state, id, own);
      const receipt = await state.controls.receipts.append({ action: "run.cancel", operationId: "cancelRuns",
        summary: "Cancelled the turn", runId: id, threadId: run.threadId, actor: by,
        detail: { status: run.status, control: JSON.parse(JSON.stringify(own)) } });
      receipts.set(id, receipt.id);
      affected.set(id, cancelAffected(id, from));
    }
    catch (error) {
      // Only a natural terminal race is a skip, not deadlines, append-only refusals or failed rollback.
      const details = error instanceof StudioProtocolError ? error.details : undefined;
      const status = details !== undefined && Object.hasOwn(details, "status") ? details.status : undefined;
      if (error instanceof StudioProtocolError && error.code === "run_not_cancellable" && (status === "succeeded" || status === "failed" || status === "refused" ||
          (error.details?.refusal === "changed" && ended((await readRunView(state, id, "public", "row")).status)))) {
        why.set(id, { runId: id, why: typeof status === "string" ? status : (await readRunView(state, id, "public", "row")).status });
      }
      else throw error;
    }
  };
  // An interrupt goes on behind a run it cannot stop: what waits or rests first, so that no queued turn starts when the running one
  // of its conversation stops, then all the running ones at once, each with its whole time. A rollback deletes: one after the
  // other, and it ends at the first run it cannot roll back.
  const running: string[] = [];
  for (const id of ids) {
    const from = (await readRunView(state, id, "public", "row")).status;
    if (ended(from)) why.set(id, { runId: id, why: from });
    else if (body.action === "rollback") await stop(id, from);
    else if (from === "running") running.push(id);
    else await stop(id, from).catch((error: unknown) => { failed.set(id, error); });
  }
  await Promise.all(running.map((id) => stop(id, "running").catch((error: unknown) => { failed.set(id, error); })));
  const cancelled = ids.filter((id) => affected.has(id)), skipped = ids.filter((id) => why.has(id));
  const receipt = cancelled.map((id) => receipts.get(id)).at(-1);
  if (receipt !== undefined) context.res.setHeader(STUDIO_RECEIPT_HEADER, receipt);
  const first = ids.find((id) => failed.has(id));
  if (first !== undefined) {
    const error = failed.get(first);
    if (!(error instanceof StudioProtocolError)) throw error;
    // The first run's own refusal, as before, with what came of every run beside it.
    throw new StudioProtocolError(error.code, error.message, error.status, { ...error.details, cancelled, skipped,
      failed: ids.filter((id) => failed.has(id)).map((id) => {
        const one = failed.get(id);
        return { runId: id, message: one instanceof StudioProtocolError ? one.message : "The server could not stop it." };
      }) });
  }
  // The batch's record: scope thread for a thread's runs, else scope run with target "batch" (the ids are in affected and skipped).
  const control = runControlRecord({
    ...("threadId" in body ? { scope: "thread" as const, target: body.threadId } : { scope: "run" as const, target: "batch" }),
    action: "cancel", actor, ...(reason === undefined ? {} : { reason }), at: state.devStore.clock().toISOString(),
    result: { status: cancelled.length > 0 ? "applied" : "noop", affected: cancelled.map((id) => affected.get(id)!), skipped: skipped.map((id) => why.get(id)!) }
  });
  context.reply.json(200, { cancelled, skipped, control } satisfies StudioBulkCancelControlResult);
}
