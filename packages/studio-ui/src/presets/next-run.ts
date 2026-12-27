// What a run that this page starts goes out with, and the words that stand on the page before it starts. The model chosen for an agent is
// looked up among the ones that can run now. Only the model picker read that list, so a start from a place without the picker (a batch, Home,
// Graph opened anew) went out with the agent's own model without a word, and that one can cost more. Every such place asks here: the choice
// goes along, or a sentence says which model runs and why it is another one. Where nobody has chosen nothing is read and nothing is said.
import { useEffect, useRef, useState } from "react";
import type { StudioPresetRef } from "@omega/studio-protocol/client";
import type { StudioConnection } from "../connection/connection.js";
import { useConnection } from "../connection/ConnectionProvider.js";
import { runningModels } from "../run-options/run-options.js";
import { assistantConfig, assistantModel } from "./assistant-words.js";
import { agentWithModel } from "./choose-again.js";
import { type ModelChoice, modelsNow, readModels } from "./useModelChoice.js";
import { type PresetControls, presetsNow, readCatalogInTime } from "./usePresets.js";

type Presets = Partial<Pick<PresetControls, "catalog" | "chosen" | "version" | "problem" | "own">>;
type Models = Pick<ModelChoice, "models"> & Partial<Pick<ModelChoice, "remembered">>;

export interface NextRun {
  /** Something was chosen here and the page has not read yet what comes of it: nothing may start before it has. */
  readonly unread: boolean;
  /** What a run adds to its body: the model chosen here, else nothing (never `model: undefined`). */
  readonly body: Record<never, never> | { readonly model: string };
  /** What runs: "house-cheap", or with a saved agent "Night shift (v1), on house-cheap"; undefined when the page cannot say. */
  readonly words: string | undefined;
  /** Why the model chosen here is not the one that runs, and which one is. */
  readonly instead: string | undefined;
  /** The choice cannot be kept to just now, so another model than the person chose would run. */
  readonly away: boolean;
}

/** Whether the model chosen here is looked up: the entry has one agent that takes a model, and the saved agent sets none. */
const takesChosen = ({ catalog, chosen, version }: Presets, { remembered = "" }: Models): boolean =>
  remembered !== "" &&
  agentWithModel(catalog) !== undefined &&
  assistantModel(chosen, version) === undefined;

const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;

/** `kept`: the model that the chat keeps for itself, for a message in it. It comes after a model that is sent, and before all others. */
export function nextRunOf(presets: Presets, choice: Models, kept?: string | null): NextRun {
  const { catalog, own = false, problem } = presets,
    chosen = presets.chosen ?? null,
    version = presets.version ?? null;
  const { remembered = "", models } = choice;
  const takes = takesChosen(presets, choice),
    set = assistantModel(chosen, version);
  const failed = catalog === undefined && problem !== undefined && (own || remembered !== "");
  const unread =
    catalog === undefined
      ? problem === undefined && (own || remembered !== "")
      : takes && models === undefined;
  const sent =
    takes && models?.some((model) => model.id === remembered) === true ? remembered : undefined;
  const holds = sent === undefined && typeof kept === "string" && kept !== "" ? kept : undefined;
  const on =
    holds !== undefined
      ? [holds]
      : [
          ...new Set(
            runningModels(catalog?.options.agents, assistantConfig(chosen, version), sent),
          ),
        ].filter((model) => typeof model === "string" && model !== "");
  const ran = on.length === 0 ? undefined : listed(on);
  const name =
    chosen === null ? undefined : `${chosen.name} (v${String(version ?? chosen.activeVersion)})`;
  const words = name === undefined || ran === undefined ? (name ?? ran) : `${name}, on ${ran}`;
  /** Another model than the one chosen here runs. */
  const other =
    !unread &&
    !failed &&
    remembered !== "" &&
    sent === undefined &&
    !(on.length === 1 && on[0] === remembered);
  const instead = failed
    ? "What was chosen here could not be read just now, so the agent runs with its default settings."
    : !other
      ? undefined
      : set === undefined
        ? `${remembered} was chosen here but cannot be used just now, so ${ran ?? "the agent's own model"} runs.`
        : holds === undefined
          ? `${chosen!.name} has a model of its own, ${ran!}, so ${remembered}, which was chosen here, is not used.`
          : `This chat keeps ${holds}, so ${remembered}, which was chosen here, is not used.`;
  return {
    unread,
    body: sent === undefined ? {} : { model: sent },
    words,
    instead,
    away: failed || (other && set === undefined),
  };
}

/** The same for a view, which reads the models of a choice made here; `presets` and `choice` are the view's own. */
export function useNextRun(entryId: string, presets: Presets, choice: Models): NextRun {
  const { connection, epoch, gate } = useConnection();
  const reads = takesChosen(presets, choice) && gate.kind === "ready";
  useEffect(() => {
    if (reads) void readModels(connection, entryId);
  }, [connection, entryId, epoch, reads]);
  return nextRunOf(presets, choice);
}

/** Whether this person chose anything for the entry here: without that a run goes out as it always did. */
export const choseHere = (entryId: string): boolean =>
  presetsNow(entryId).own || modelsNow(entryId).remembered !== "";

/** What a run goes out with from a place that has no picker (Home), as the page knows it now. */
export function nextRunNow(
  entryId: string,
): NextRun & { readonly preset: StudioPresetRef | null | undefined } {
  const presets = presetsNow(entryId);
  return {
    ...nextRunOf(presets, modelsNow(entryId)),
    preset: presets.own ? presets.ref : undefined,
  };
}

/** Reads what a choice made here comes to. It never fails, nor waits without end: what could not be read is said. */
export async function readNextRun(connection: StudioConnection, entryId: string): Promise<void> {
  if (presetsNow(entryId).catalog === undefined) await readCatalogInTime(connection, entryId);
  if (presetsNow(entryId).catalog !== undefined && modelsNow(entryId).remembered !== "")
    await readModels(connection, entryId);
}

/** For a start that was quicker than the page: nothing went out, and the line beside it says now which model runs and why. */
export const NOT_SENT_YET =
  "Nothing was sent yet, because another model than the one chosen here would run. Send again to go on.";

/** Stands on the page from the press on, while a start waits for the answer. */
export const CHECKING = "Checking which model runs…";

/**
 * For a view whose start came before the page has read what a choice made here comes to. One start waits at a time: a second press while it
 * waits starts nothing (`waits`), or each press would be a run of its own once the answer is there.
 */
export function useFirstRead(entryId: string): {
  readonly checking: boolean;
  waits(): boolean;
  /** True when the view shows that the choice made here goes along. What goes out is what the view shows, so it has to have drawn the answer. */
  read(shown: () => NextRun): Promise<boolean>;
} {
  const { connection } = useConnection();
  const [checking, setChecking] = useState(false);
  const busy = useRef(false);
  return {
    checking,
    waits: () => busy.current,
    read: async (shown) => {
      busy.current = true;
      setChecking(true);
      try {
        await readNextRun(connection, entryId);
        for (let turn = 0; shown().unread && turn < 100; turn++)
          await new Promise((resolve) => setTimeout(resolve, 10));
        return !shown().unread && !shown().away;
      } finally {
        busy.current = false;
        setChecking(false);
      }
    },
  };
}
