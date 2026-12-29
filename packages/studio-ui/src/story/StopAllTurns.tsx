// Stop all: one call that stops every queued and running turn of the conversation (POST /studio/v1/runs/cancel).
// Interrupt keeps each turn's checkpoints; it never rolls back. It shows only when it can act, for two or more turns:
// one turn is stopped by the composer's own Cancel.
import { useEffect, useRef, useState } from "react";
import { useConnection } from "../connection/ConnectionProvider.js";
import type { StopOutcome } from "../runs/stop-outcome.js";

export interface StopAllTurnsProps {
  readonly threadId: string;
  /** Turns of this conversation that are queued or running now. */
  readonly executing: number;
  /** The conversation changed (or may have): read it again. */
  readonly onStopped: () => void;
}

const turns = (count: number) => (count === 1 ? "1 turn" : `${count} turns`);

function stoppedNotice(cancelled: number, skipped: number): string {
  if (cancelled === 0) return "Nothing to stop. Those turns had already finished.";
  return skipped > 0 ? `Stopped ${turns(cancelled)}. ${skipped} had already finished.` : `Stopped ${turns(cancelled)}.`;
}

export function StopAllTurns({ threadId, executing, onStopped }: StopAllTurnsProps) {
  const context = useConnection();
  const ready = Object.hasOwn(context, "gate") && context.gate.kind === "ready";
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  // A notice belongs to the conversation it was said for.
  useEffect(() => { setNotice(undefined); setProblem(undefined); }, [threadId]);

  const stop = () => {
    setStopping(true); setNotice(undefined); setProblem(undefined);
    context.connection.call((api) => api.cancelRuns({ threadId, status: "all" })).then(
      (result) => {
        if (!active.current) return;
        setStopping(false);
        setNotice(stoppedNotice(result.cancelled.length, result.skipped.length));
        onStopped();
      },
      (error: unknown) => {
        if (!active.current) return;
        setStopping(false);
        // Some turns may be stopped already, so the conversation is read again.
        const message = (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");
        // What came of each turn (runs/stop-outcome.ts), read here: the page's first view has a size budget.
        const { cancelled = [], failed } = (error as { readonly details?: Partial<StopOutcome> }).details ?? {};
        setProblem(failed === undefined
          ? `Couldn't stop all the turns: ${message}. Some may already be stopped. Try again, or cancel a turn on its own.`
          : `Stopped ${cancelled.length} of ${cancelled.length + failed.length}. ${message}.`);
        onStopped();
      }
    );
  };

  return (
    <>
      {ready && executing >= 2 && !stopping && (
        <>
          <p className="muted" data-testid="stop-all-line">{executing} turns are queued or running in this conversation.</p>
          <button type="button" className="button" data-variant="secondary" data-testid="stop-all-turns" onClick={stop}>Stop all {executing}</button>
        </>
      )}
      {stopping && <span className="muted" role="status">Stopping…</span>}
      {notice !== undefined && <p className="muted" role="status" data-testid="stop-all-notice">{notice}</p>}
      {problem !== undefined && <p className="form-problem" role="alert" data-testid="stop-all-problem">{problem}</p>}
    </>
  );
}
