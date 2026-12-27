// The worker's state in the header's status position (UX spec §4.6, §5.1): "Reloading…" while a new worker
// loads changed code, and one quiet line when none runs (the project did not load, or workers kept exiting). Each is
// words in the header's flow, cut to fit with the whole sentence one hover away, never a box over the page. What a
// reload did ("Code reloaded") is said in the conversation, in the story's flow (ReloadLine.tsx), never over it.
// Nothing is disabled meanwhile: a run started during a reload waits for the new worker. With `--reload=defer` the reload itself
// waits for the runs that are going, and the line says so.

import type { ReactElement } from "react";
import { useDevState } from "./DevEvents.js";
import { changeWaitsWords, devProblemLine } from "./dev-state.js";
import "./drift.css";

export function DevStatus(): ReactElement | null {
  const state = useDevState();
  const { reloading, problem, waits } = state;
  // With `--reload=defer` nothing reloads before the runs that are going have ended.
  const deferred = waits !== undefined && waits.until === undefined ? waits.runs : undefined;
  if (reloading)
    return (
      <span
        className="quiet dev-status"
        data-testid="dev-reloading"
        role="status"
        title={deferred === undefined ? "Reloading your code" : changeWaitsWords(deferred)}
      >
        {deferred === undefined
          ? "Reloading…"
          : `Change waits for ${deferred === 1 ? "1 run" : `${deferred} runs`}`}
      </span>
    );
  if (problem === undefined) return null;
  const line = devProblemLine(state);
  // The line may be cut to fit; its hover holds it whole, then the server's own words.
  return <span className="problem dev-status" data-testid="dev-problem" role="status" title={`${line}\n\n${problem}`}>{line}</span>;
}
