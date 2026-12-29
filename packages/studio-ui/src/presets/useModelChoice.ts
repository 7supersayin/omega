// The model the next run or message uses, per entry: one concern. Every view of one entry (the chat bar, the
// composer's foot) shares one list and one choice through a small store. The list is the models the entry's
// execution registered that can run now; the choice is remembered per person, project and entry in this browser (a choice can cost
// money, so it never reaches another person who signs in here, nor another project on the same address: project-scope.ts), and a remembered model
// that is no longer on the list is dropped, so a send never meets `model_unknown`. An agent on the offline echo stub can
// be switched to a real model that it does not list (add-model/SwitchModelSheet.tsx): the server takes that one while its
// provider has a key, so it is on the list then. Reads are numbered like presets': an answer to an older read never
// replaces a newer one's.

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { getModels, type StudioClient, type StudioConfiguredModel } from "@omega/studio-protocol/client";
import { readKeySources } from "../add-model/model-access.js";
import type { StudioConnection } from "../connection/connection.js";
import { useConnection } from "../connection/ConnectionProvider.js"; import { onAccountChange, personKey } from "../connection/account.js";
import { activeProject, onProjectChange, type ProjectScope } from "../connection/project-scope.js";
import { isEchoModel, REAL_MODEL_OPTIONS } from "../story/echo-model.js"; import { inTime } from "./in-time.js";

interface EntryModels {
  readonly models: readonly StudioConfiguredModel[] | undefined;
  /** The model on this list, or switched to, that was chosen here before choices named a person, while the one who is signed in has not chosen. */
  readonly before?: StudioConfiguredModel | undefined;
}

/**
 * One entry of one project, for one person (`who`: account.ts personKey, "" where the server names nobody). Everything here is kept under it,
 * on the page and in the browser.
 */
interface Place { readonly id: string; readonly who: string; readonly entryId: string; readonly scope: ProjectScope }
const placeOf = (entryId: string, who = personKey()): Place => { const scope = activeProject(); return { id: `${who}:${scope.id}:${entryId}`, who, entryId, scope }; };
const CHOICE = "omega-studio-model";
/** Set while the choice is a model that the entry was switched to: only an entry with one agent that can take a model is asked about here. */
const SWITCHED = "omega-studio-switched";
const state = new Map<string, EntryModels>();
/** The choice per place for this page's life ("" for none), also when the browser keeps no storage. */
const choices = new Map<string, string>();
const switched = new Map<string, string>();
const listeners = new Set<() => void>();
const started = new Map<string, number>();
const kept = new Map<string, number>();
const EMPTY: EntryModels = { models: undefined };

function notify(): void { for (const listener of listeners) listener(); }
onProjectChange(notify); onAccountChange(notify);

function update(place: Place, next: EntryModels): void {
  state.set(place.id, next);
  notify();
}

/** What was chosen at `place`: on this page, else in this browser. "" for none. */
function read(page: ReadonlyMap<string, string>, name: string, place: Place): string {
  const known = page.get(place.id);
  if (known !== undefined || !place.scope.kept) return known ?? "";
  try {
    const stored = window.localStorage.getItem(`${name}${place.id}`);
    if (stored !== null || name !== CHOICE || place.who !== "") return stored ?? "";
    // Before, a choice stood under the entry alone, for every project on the address. It is not taken over, but for the offline echo model: that one
    // costs nothing, and without it a person who had picked it would go on with the agent's own model.
    const before = window.localStorage.getItem(`${name}:${place.entryId}`) ?? "";
    return isEchoModel(before) ? before : "";
  } catch { return ""; }
}

function write(page: Map<string, string>, name: string, place: Place, value: string): void {
  page.set(place.id, value);
  if (!place.scope.kept) return;
  try { window.localStorage.setItem(`${name}${place.id}`, value); } catch { /* a per-viewer convenience; for this page's life then */ }
}

/** Whether the person here has chosen for this entry in this project; the agent's own model is a choice too. */
function hasChosen(place: Place): boolean {
  if (choices.has(place.id)) return true;
  try { return place.scope.kept && window.localStorage.getItem(`${CHOICE}${place.id}`) !== null; } catch { return false; }
}

/** The model that messages from this page went out with before choices named a person, while the one who is signed in has not chosen. */
export function modelOfNobody(entryId: string): StudioConfiguredModel | undefined {
  const place = placeOf(entryId);
  return hasChosen(place) ? undefined : state.get(place.id)?.before;
}

/** What stands in the picker now is this person's choice from here on. */
export function keepModel(entryId: string): void {
  const place = placeOf(entryId);
  if (!hasChosen(place)) write(choices, CHOICE, place, "");
}

/** The models the entry's execution registered that can run now. */
async function listedModels(api: StudioClient, entryId: string): Promise<readonly StudioConfiguredModel[]> {
  const answer = await getModels(api, entryId);
  const list = Object.hasOwn(answer, "models") && Array.isArray(answer.models) ? answer.models : [];
  return list.filter((model) => model !== null && typeof model === "object" && Object.hasOwn(model, "available") && model.available === true
    && Object.hasOwn(model, "id") && typeof model.id === "string");
}

/** The real model that an agent on the echo stub was switched to, while its provider has a key; undefined for any other choice. */
async function switchedModel(api: StudioClient, place: Place, listed: readonly StudioConfiguredModel[]): Promise<StudioConfiguredModel | undefined> {
  const id = read(choices, CHOICE, place), option = REAL_MODEL_OPTIONS.find((item) => item.model === id);
  if (option === undefined || listed.some((model) => model.id === option.model) || !listed.some((model) => isEchoModel(model.id))) return undefined;
  const sources = await readKeySources(api).catch(() => []);
  return sources.some((source) => source.id === option.provider) ? { id: option.model, provider: option.provider, displayName: option.model, available: true } : undefined;
}

/** That model, for a message sent where no picker is shown (Home). The server is asked only when such a choice was made. */
export async function switchedModelOf(api: StudioClient, entryId: string): Promise<string | undefined> {
  const place = placeOf(entryId), id = read(choices, CHOICE, place);
  if (id === "" || read(switched, SWITCHED, place) !== id) return undefined;
  try { return (await switchedModel(api, place, await listedModels(api, entryId)))?.id; } catch { return undefined; }
}

/** Reads them, and is done after a limit at the latest: with no answer by then nothing is known to run, until the answer comes after all. */
export function readModels(connection: StudioConnection, entryId: string): Promise<void> {
  const place = placeOf(entryId);
  return inTime(readList(connection, place), () => { if (state.get(place.id)?.models === undefined) update(place, { models: [] }); });
}

async function readList(connection: StudioConnection, place: Place): Promise<void> {
  const { entryId } = place, number = (started.get(place.id) ?? 0) + 1;
  started.set(place.id, number);
  let next: EntryModels;
  try {
    next = await connection.call(async (api) => {
      const listed = await listedModels(api, entryId), other = await switchedModel(api, place, listed);
      write(switched, SWITCHED, place, other?.id ?? "");
      const nobodys = placeOf(entryId, ""), id = place.who === "" || hasChosen(place) ? "" : read(choices, CHOICE, nobodys);
      const before = id === "" ? undefined : listed.find((model) => model.id === id) ?? await switchedModel(api, nobodys, listed);
      return { models: other === undefined ? listed : [...listed, other], before };
    });
  } catch { next = { models: [] }; }
  if (number > (kept.get(place.id) ?? 0)) { kept.set(place.id, number); update(place, next); }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export interface ModelChoice {
  /** The models that can run now; undefined until read. */
  readonly models: readonly StudioConfiguredModel[] | undefined;
  /** The chosen model, only while it is on the list. */
  readonly chosen: string | undefined;
  /** What was chosen here, on the list or not; "" for none. */
  readonly remembered: string;
  choose(id: string | undefined): void;
  /** What a run or message adds to its body: the chosen model, else nothing (never `model: undefined`). */
  readonly body: Record<never, never> | { readonly model: string };
}

/** Reads the entry's model list when `enabled`: only the picker, once the entry can take a model, asks the server. */
export function useReadModels(entryId: string, enabled: boolean): void {
  const { connection, epoch, gate } = useConnection();
  const ready = gate.kind === "ready";
  useEffect(() => {
    if (ready && enabled) { void readModels(connection, entryId); return; }
    // The picker is not shown: forget the list, so a model chosen earlier is never sent (it is on no list).
    const place = placeOf(entryId);
    if (!enabled && state.get(place.id)?.models !== undefined) {
      started.set(place.id, (started.get(place.id) ?? 0) + 1);
      kept.set(place.id, started.get(place.id) ?? 0);
      update(place, EMPTY);
    }
  }, [connection, entryId, epoch, ready, enabled]);
}

/** The shared choice; it reads nothing itself, so a view that only sends with it adds no request. */
export function useModelChoice(entryId: string): ModelChoice {
  const current = useSyncExternalStore(subscribe, () => state.get(placeOf(entryId).id) ?? EMPTY, () => EMPTY);
  const choose = useCallback((id: string | undefined) => {
    const place = placeOf(entryId);
    write(choices, CHOICE, place, id ?? "");
    update(place, { ...(state.get(place.id) ?? EMPTY) });
  }, [entryId]);
  const remembered = read(choices, CHOICE, placeOf(entryId));
  const chosen = remembered !== "" && current.models?.some((model) => model.id === remembered) === true ? remembered : undefined;
  return { models: current.models, chosen, remembered, choose, body: chosen === undefined ? {} : { model: chosen } };
}

/** The same without a view: the model chosen here ("" for none) and the ones that can run now, as this page has read them. */
export function modelsNow(entryId: string): Pick<ModelChoice, "models" | "remembered"> {
  const place = placeOf(entryId);
  return { models: state.get(place.id)?.models, remembered: read(choices, CHOICE, place) };
}
