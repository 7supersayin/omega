// Asked before a cut-off run goes on (one concern): Continue starts the step that was at work again from its beginning, so
// a payment or a mail it had already sent goes out twice. Every Continue of a run passes here, the keyboard's too. Where a
// journal of the calls is kept (cut-off.ts keepsCalls), an agent's step is not asked about: the run stops at a call whose
// outcome is not known.

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type { StudioGraphDocument, StudioRunView } from "@omega/studio-protocol/client";
import { useModalFocus } from "../app/useModalFocus.js";
import { useConnection } from "../connection/ConnectionProvider.js";
import { cutOffSteps, keepsCalls, stepNames, type CutOffStep } from "./cut-off.js";
import type { RunPhase } from "./status.js";

/** What Continue does to the steps that were at work: the sentence omega dev says in the terminal too. */
export function againWords(steps: readonly Pick<CutOffStep, "name">[]): string {
  const names = stepNames(steps);
  return steps.length > 1
    ? `The steps ${names} start again from their beginning; what they already did outside the graph can happen a second time.`
    : `The step ${names === "" ? "that was at work" : names} starts again from its beginning; what it already did outside the graph can happen a second time.`;
}

/** What brought the question: a press and where it was, or a key. */
export type Opener = { readonly x: number; readonly y: number } | "key" | undefined;

/** The second press of a double click, also of a slow one, and a second Enter come within this time, and are no answer. */
const SECOND_MS = 1_000;
/** So near to the first press lies the second one, of a mouse or of a finger. A press elsewhere is an answer at once. */
const SECOND_PX = 12;
const SECOND_TOUCH_PX = 24;
const MODIFIERS: ReadonlySet<string> = new Set(["Control", "Meta", "Shift", "Alt", "AltGraph"]);

export function ContinueAgainSheet({
  steps,
  opener,
  confirm,
  close,
  look,
}: {
  /** The steps that run again; none when the run could not be read. */
  readonly steps: readonly CutOffStep[];
  readonly opener?: Opener;
  readonly confirm: () => void;
  readonly close: () => void;
  /** Shows one step, so that a person can look first. */
  readonly look?: ((id: string) => void) | undefined;
}): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  useModalFocus(root, close, "#continue-again-keep");
  const names = stepNames(steps),
    one = steps.length === 1;
  const came = useRef(Date.now());
  const isSecond = useRef(false);
  const beganBeside = useRef(false);
  const otherKey = useRef(false);
  const heldSpace = useRef(false);
  const justCame = () => Date.now() - came.current < SECOND_MS;
  return (
    <div
      className="sheet-backdrop"
      onPointerDownCapture={(event) => {
        const near = event.pointerType === "touch" ? SECOND_TOUCH_PX : SECOND_PX;
        isSecond.current =
          typeof opener === "object" &&
          justCame() &&
          Math.hypot(event.clientX - opener.x, event.clientY - opener.y) < near;
        beganBeside.current = event.target === event.currentTarget && !isSecond.current;
      }}
      // Where the question came under the pointer, the second press must not run the step again.
      onClickCapture={(event) => {
        if (event.detail > 0 && isSecond.current) event.stopPropagation();
      }}
      // Enter means "Not now" here: the second one of the two that brought the question would close it again.
      onKeyDownCapture={(event) => {
        if (event.key !== "Enter" && event.key !== " ") {
          if (!MODIFIERS.has(event.key)) otherKey.current = true;
          return;
        }
        heldSpace.current = false;
        if (!event.repeat && (opener !== "key" || otherKey.current || !justCame())) return;
        heldSpace.current = event.key === " ";
        event.preventDefault();
        event.stopPropagation();
      }}
      // A button is pressed with the space bar when the key comes up.
      onKeyUpCapture={(event) => {
        if (event.key === " " && heldSpace.current) event.preventDefault();
      }}
      // Only a press that began beside the question closes it.
      onClick={() => {
        if (beganBeside.current) close();
      }}
      data-testid="continue-again-backdrop"
    >
      <div
        ref={root}
        className="sheet"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="continue-again-title"
        aria-describedby="continue-again-text"
        onClick={(event) => event.stopPropagation()}
        data-testid="continue-again"
      >
        <h2 id="continue-again-title" className="sheet-title">
          {names === "" ? "Continue this run?" : `Run ${names} again?`}
        </h2>
        <p id="continue-again-text" className="sheet-text">
          {againWords(steps)} A payment or a mail would go out twice; a step that only reads does no
          harm. Every finished step is kept.
        </p>
        <div className="sheet-actions deploy-actions">
          <button
            type="button"
            className="button"
            data-variant="primary"
            onClick={confirm}
            data-testid="continue-again-confirm"
          >
            {names === "" ? "Continue" : one ? "Run it again" : "Run them again"}
          </button>
          {look !== undefined && one && names !== "" && (
            <button
              type="button"
              className="button"
              data-variant="secondary"
              onClick={() => {
                close();
                look(steps[0]!.id);
              }}
              data-testid="continue-again-look"
            >
              Look at it first
            </button>
          )}
          <button
            type="button"
            id="continue-again-keep"
            className="button"
            data-variant="secondary"
            onClick={close}
            data-testid="continue-again-keep"
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}

export interface ContinueGuard {
  /** Continues `runId`, after the question when a step that can act outside runs again; `view` is that run as the page read it. */
  readonly ask: (runId: string, view?: StudioRunView | undefined) => void;
  readonly sheet: ReactElement | null;
}

/**
 * `go` continues a run; `ask` puts the question before it. `shown` is the run on screen, whose view is taken when `ask` gets
 * none. A run whose reading is older than its stop is read again first, and asked about in general words when it cannot be:
 * once at a time, and what comes back counts only while the person has decided nothing else since.
 */
export function useContinueGuard({
  shown,
  entry,
  graph,
  go,
  look,
}: {
  readonly shown:
    | {
        readonly runId: string;
        readonly status: RunPhase;
        readonly view: StudioRunView | undefined;
      }
    | undefined;
  /** The entry the runs are of, as the server lists it. */
  readonly entry: object | undefined;
  readonly graph: StudioGraphDocument | undefined;
  readonly go: (runId: string) => void;
  readonly look?: ((id: string) => void) | undefined;
}): ContinueGuard {
  const { connection } = useConnection();
  const [asked, setAsked] = useState<
    | { readonly runId: string; readonly steps: readonly CutOffStep[]; readonly opener: Opener }
    | undefined
  >();
  // What the person did last, wherever on the page: the press or the key that brings the question.
  const last = useRef<Opener>(undefined);
  useEffect(() => {
    const pressed = (event: PointerEvent) => {
      last.current = { x: event.clientX, y: event.clientY };
    };
    const typed = () => {
      last.current = "key";
    };
    window.addEventListener("pointerdown", pressed, true);
    window.addEventListener("keydown", typed, true);
    return () => {
      window.removeEventListener("pointerdown", pressed, true);
      window.removeEventListener("keydown", typed, true);
    };
  }, []);
  const latest = useRef({ shown, entry, graph, go });
  latest.current = { shown, entry, graph, go };
  // The reading that is on its way. Taken away, its answer is not looked at any more.
  const reading = useRef<{ readonly runId: string } | undefined>(undefined);
  // Another turn on screen (the Back button): the question about the one before goes, and so does a reading for it.
  const shownId = shown?.runId;
  useEffect(() => {
    if (reading.current?.runId !== shownId) reading.current = undefined;
    setAsked((current) => (current?.runId === shownId ? current : undefined));
  }, [shownId]);
  useEffect(
    () => () => {
      reading.current = undefined;
    },
    [],
  );
  const ask = useCallback(
    (runId: string, given?: StudioRunView | undefined) => {
      const here = latest.current.shown?.runId === runId ? latest.current.shown : undefined;
      const decide = (view: StudioRunView) => {
        reading.current = undefined;
        const kept = keepsCalls(latest.current.entry, connection.info?.server?.name);
        const steps = cutOffSteps(view, latest.current.graph).filter(
          (step) => step.acts && !(kept && step.agent),
        );
        if (steps.length > 0) setAsked({ runId, steps, opener: last.current });
        else latest.current.go(runId);
      };
      const read = given ?? here?.view;
      if (read?.status === "interrupted") decide(read);
      else if ((here?.status ?? read?.status) === "paused") {
        reading.current = undefined;
        latest.current.go(runId);
      }
      // Continue is offered as soon as the run is known to be cut off; what the page holds of it can be from before that. Then
      // it is read again: an older reading names the wrong step, or none.
      else if (reading.current?.runId !== runId) {
        const own = { runId };
        reading.current = own;
        void connection
          .call((api) => api.getRun(runId))
          .then(
            (fresh) => {
              if (reading.current === own) decide(fresh);
            },
            () => {
              if (reading.current !== own) return;
              reading.current = undefined;
              setAsked({ runId, steps: [], opener: last.current });
            },
          );
      }
    },
    [connection],
  );
  const close = useCallback(() => {
    reading.current = undefined;
    setAsked(undefined);
  }, []);
  return {
    ask,
    sheet:
      asked === undefined ? null : (
        <ContinueAgainSheet
          steps={asked.steps}
          opener={asked.opener}
          close={close}
          confirm={() => {
            close();
            latest.current.go(asked.runId);
          }}
          look={look}
        />
      ),
  };
}
