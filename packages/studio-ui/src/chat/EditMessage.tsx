// "Edit" on a person's earlier message: opens the text in place; "Send edited" writes the message again (same id, edited
// content) into the graph's state at the checkpoint where it is the last message (chat/bridge-edit.ts) and runs the graph on from
// there, in one new run that the route follows. The run it came from is not touched. A refusal is in words, as an alert.

import { useEffect, useRef, useState, type ReactElement } from "react";
import { useConnection } from "../connection/ConnectionProvider.js";
import { editedForkRequest, editRefusal, type EditPoint } from "./bridge-edit.js";
import { deploymentStopView, subscribeDeploymentStop } from "../deployment/stop-state.js";

export function EditMessage({ runId, point, text, label, onStarted, busy, setBusy }: {
  /** The run that holds the point: the shown one, or an earlier turn's. */
  readonly runId: string; readonly point: EditPoint; readonly text: string;
  /** Names the message for a screen reader: every message has the same visible words. */
  readonly label: string;
  /** The new run, and the words it answers. */
  readonly onStarted: (run: { readonly id: string; readonly threadId?: string | null }, text: string) => void;
  /** One fork starts at a time on the screen (shared with "Rerun from here"). */
  readonly busy: boolean; readonly setBusy: (busy: boolean) => void;
}): ReactElement {
  const { connection } = useConnection();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(text);
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>();
  // A refused edit is superseded by a confirmed resume.
  useEffect(() => {
    let mode = deploymentStopView().mode;
    return subscribeDeploymentStop(() => {
      const next = deploymentStopView().mode;
      if (next === "running" && mode !== next) setRefusal(undefined);
      mode = next;
    });
  }, []);
  // An edit that settles after this message's action is gone (the person moved on) says nothing here.
  // Set again on mount: StrictMode runs an effect's cleanup and then the effect once more.
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // Focus goes into the text when Edit opens and back to the Edit button when Cancel closes it (not on first render).
  const field = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    if (!moveFocus.current) return;
    (open ? field.current : editButton.current)?.focus();
  }, [open]);
  const send = () => {
    if (starting || busy || draft.trim() === "") return;
    setStarting(true);
    setBusy(true);
    setRefusal(undefined);
    connection.call((api) => api.fork(runId, editedForkRequest(point, draft), { background: true })).then(
      (answer) => { setBusy(false); if (alive.current) onStarted(answer.run, draft); },
      (error: unknown) => { setBusy(false); if (!alive.current) return; setStarting(false); setRefusal(editRefusal(error, connection.info)); }
    );
  };
  if (!open) {
    return (
      <div className="chat-rerun">
        <button type="button" className="link-button" aria-label={`Edit: ${label}`} ref={editButton} onClick={() => { setDraft(text); moveFocus.current = true; setOpen(true); }} data-testid="chat-edit"
          title="Opens this message to change it; sending it starts a new run from there.">Edit</button>
      </div>
    );
  }
  return (
    <div className="chat-rerun chat-edit">
      <p className="quiet" data-testid="chat-edit-note">Editing starts a new run from here; the later messages stay in the earlier run.</p>
      <textarea ref={field} className="chat-field" rows={2} value={draft} aria-label={`Edited ${label}`} onChange={(event) => setDraft(event.target.value)}
        data-testid="chat-edit-text" />
      <div className="chat-edit-actions">
        {/* Not while another fork on the screen is starting: it could not act. */}
        {draft.trim() !== "" && (starting || !busy) && (
          <button type="button" className="link-button" aria-label={starting ? undefined : `Send edited: ${label}`} aria-busy={starting} onClick={send}
            data-testid="chat-edit-send">
            {starting ? "Starting…" : "Send edited"}
          </button>
        )}
        {!starting && <button type="button" className="link-button" aria-label={`Cancel edit: ${label}`} onClick={() => { setOpen(false); setRefusal(undefined); }}
          data-testid="chat-edit-cancel">Cancel</button>}
      </div>
      {refusal !== undefined && <p className="quiet" role="alert" data-testid="chat-edit-refusal">{refusal}</p>}
    </div>
  );
}
