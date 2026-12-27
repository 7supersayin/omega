// The calls behind a turn's step rows: one concern. When a steps group is open, each step it shows that ran in this
// run (a reused step's calls are on the run it came from) has its node's Calls list read once, for the row's meta (the
// tool call and its arguments, or the models called) and the Steps level's detail. Read again when the run moves.

import { useEffect, useState } from "react";
import { getRunCalls, type StudioNodeCall } from "@omega/studio-protocol/client";
import { useConnection } from "../connection/ConnectionProvider.js";

export function useStepCalls(runId: string, nodeIds: readonly string[], open: boolean, changed: string): ReadonlyMap<string, readonly StudioNodeCall[]> {
  const { connection, epoch } = useConnection();
  const [calls, setCalls] = useState<{ readonly key: string; readonly byNode: ReadonlyMap<string, readonly StudioNodeCall[]> }>({ key: "", byNode: new Map() });
  const wanted = [...new Set(nodeIds)].sort().join(",");
  const key = `${runId}|${wanted}|${changed}`;
  useEffect(() => {
    if (!open || wanted === "") return;
    let alive = true, next = 0;
    const ids = wanted.split(","), byNode = new Map<string, readonly StudioNodeCall[]>();
    // Cap at 2 concurrent step-call reads so Stop and user clicks always have a free browser connection.
    void Promise.all(Array.from({ length: Math.min(2, ids.length) }, async () => {
      while (alive && next < ids.length) {
        const id = ids[next++]!;
        try { byNode.set(id, (await connection.call((api) => getRunCalls(api, runId, id))).calls); } catch { /* ignore */ }
      }
    })).then(() => { if (alive) setCalls({ key, byNode }); });
    return () => { alive = false; };
  }, [connection, epoch, runId, wanted, open, key]);
  return calls.key.startsWith(`${runId}|`) ? calls.byNode : new Map();
}
