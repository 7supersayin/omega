// An entry's run presets on the page: one concern. Every view of one entry (the run bar, Chat, the node
// gear, the presets sheet) shares one catalog and one choice through a small store: the choice is the
// preset the next run or message uses (null: the entry as written), remembered per person and entry in this browser;
// until one is chosen, the entry's default preset is. A write resolves only once the catalog has been read
// again for every view, so whatever follows it (choosing the new preset, the gear's next save) sees it.
// Reads are numbered: an answer to an older read never replaces a newer one's.

import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { StudioClient, StudioPreset, StudioPresetCatalog, StudioPresetRef } from "@omega/studio-protocol/client";
import type { StudioConnection } from "../connection/connection.js";
import { useConnection } from "../connection/ConnectionProvider.js"; import { onAccountChange, perPerson, personKey } from "../connection/account.js";
import { recordRefusal } from "../connection/refusals-seen.js";
import { splitCatalog, type HiddenPreset } from "./preset-reduced.js"; import { inTime } from "./in-time.js";

interface EntryPresets {
  readonly catalog: StudioPresetCatalog | undefined;
  /** Presets the caller may see by name only (omega serve, no assistants:read): not in `catalog`, never chosen or edited. */
  readonly hidden: readonly HiddenPreset[];
  readonly problem: string | undefined;
  /** The reason the server gave for each action it refused this caller (by action: "default", "create", "edit", "delete"). */
  readonly refused: Readonly<Record<string, string>>;
  /** Bumped by every write and reload; views read the catalog again when it moves. */
  readonly reads: number;
}

/** `who`: the person (account.ts personKey), "" where the server names nobody. */
const CHOICE_KEY = (entryId: string, who = personKey()) => `omega-studio-preset${who}:${entryId}`;
/** Kept as the choice of a person who goes on with the entry's default, also when that becomes another one. No preset has this id. */
const FOLLOW = "*";
const state = perPerson(() => new Map<string, EntryPresets>());
/** The choice per entry for this page's life, also when the browser keeps no storage. */
const choices = perPerson(() => new Map<string, string>());
/** The version pinned per entry for this page's life: the preset it belongs to and the version. No pin follows the active version. */
const pins = perPerson(() => new Map<string, { readonly presetId: string; readonly version: number } | null>());
const listeners = new Set<() => void>(); onAccountChange(() => { for (const listener of listeners) listener(); });
/** Per entry: the number of the last read started, and of the last read whose answer was kept. */
const started = perPerson(() => new Map<string, number>());
const kept = perPerson(() => new Map<string, number>());
const NONE_REFUSED: Readonly<Record<string, string>> = Object.freeze({});
const EMPTY: EntryPresets = { catalog: undefined, hidden: [], problem: undefined, refused: NONE_REFUSED, reads: 0 };

function update(entryId: string, next: Partial<EntryPresets>): void {
  state().set(entryId, { ...(state().get(entryId) ?? EMPTY), ...next });
  for (const listener of listeners) listener();
}

/** Reads the entry's catalog; its answer is kept only if no read started after it was kept first. */
async function readCatalog(connection: StudioConnection, entryId: string): Promise<void> {
  const mine = state(), number = (started().get(entryId) ?? 0) + 1;
  started().set(entryId, number);
  try {
    const { catalog, hidden } = splitCatalog(await connection.call((api) => api.presets(entryId)));
    if (number > (kept().get(entryId) ?? 0)) { kept().set(entryId, number); update(entryId, { catalog, hidden, problem: undefined }); }
  } catch (error) {
    // Not on the list of another person who signed in meanwhile.
    if (mine === state() && number > (kept().get(entryId) ?? 0)) update(entryId, { problem: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

/** The same, never failing, and done after a limit at the latest: with no answer by then the page says so, until the answer comes after all. */
export function readCatalogInTime(connection: StudioConnection, entryId: string): Promise<void> {
  const mine = state();
  return inTime(readCatalog(connection, entryId).catch(() => undefined), () => {
    if (mine === state() && catalogNow(entryId) === undefined) update(entryId, { problem: "The server has not answered yet." });
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export interface PresetControls {
  readonly catalog: StudioPresetCatalog | undefined;
  /** Presets shown by name only to this caller; empty or absent when the caller reads them all. */
  readonly hidden?: readonly HiddenPreset[];
  readonly problem: string | undefined;
  /** What the server refused this caller, by action, with its reason: a refused control stays disabled with the reason. */
  readonly refused?: Readonly<Record<string, string>>;
  /** Records a refusal (a 403) of an action. */
  refuse?(action: string, reason: string): void;
  /** Whether this person chose one here (the entry as written too), rather than going on with the entry's default. */
  readonly own?: boolean;
  /** The chosen preset, or null for the entry as written. */
  readonly chosen: StudioPreset | null;
  choose(presetId: string | null): void;
  /** The version the chosen preset is pinned to, or null while the next runs follow its active version. */
  readonly version: number | null;
  /** Set when a pinned version no longer exists and the active version is used instead: one plain line. */
  readonly versionGone: string | undefined;
  /** Pins the chosen preset's version (null: follow the active version). */
  chooseVersion(version: number | null): void;
  /** What a run or message sends: the chosen preset, or null (as written); undefined before the catalog is read. */
  readonly ref: StudioPresetRef | null | undefined;
  /** Runs a write, then reads the catalog again; resolves with the write's result once the catalog is current. */
  write<T>(call: (api: StudioClient) => Promise<T>): Promise<T>;
}

export function usePresets(entryId: string): PresetControls {
  const { connection, epoch, gate } = useConnection();
  const current = useSyncExternalStore(subscribe, () => state().get(entryId) ?? EMPTY);
  const ready = gate.kind === "ready";
  useEffect(() => {
    if (ready) void readCatalogInTime(connection, entryId);
  }, [connection, entryId, epoch, ready, current.reads]);
  const catalog = current.catalog?.entryId === entryId ? current.catalog : undefined;
  const chosen = chosenOf(entryId, catalog);
  const refuse = useCallback((action: string, reason: string) => {
    recordRefusal(`assistants:${action}`, reason);
    update(entryId, { refused: { ...(state().get(entryId)?.refused ?? NONE_REFUSED), [action]: reason } });
  }, [entryId]);
  // Choosing a preset ("use this", from the picker, a node's settings or Try this call) follows its active version.
  const choose = useCallback((presetId: string | null) => {
    // A preset the caller sees by name only cannot be run with (the server answers it as unknown): never chosen.
    if (presetId !== null && state().get(entryId)?.hidden.some((item) => item.id === presetId)) return;
    writeChoice(entryId, presetId);
    writePin(entryId, undefined);
    update(entryId, {});
  }, [entryId]);
  const chooseVersion = useCallback((version: number | null) => {
    const preset = chosenOf(entryId, state().get(entryId)?.catalog);
    // Pinning the active version is following it: the next activation moves the runs on, as "(active)" says.
    const follow = version === null || preset === null || version === preset.activeVersion;
    writePin(entryId, follow ? undefined : { presetId: preset.id, version });
    update(entryId, {});
  }, [entryId]);
  const pin = chosen === null ? undefined : pinOf(entryId, chosen);
  const [, version] = presetNow(entryId, catalog);
  const write = useCallback(async <T,>(call: (api: StudioClient) => Promise<T>): Promise<T> => {
    const before = pinnedVersions(entryId);
    try { return await connection.call(call); } finally {
      // Read again before resolving; if that read fails, every view reads again on its own.
      try { await readCatalog(connection, entryId); }
      catch { update(entryId, { reads: (state().get(entryId)?.reads ?? 0) + 1 }); }
      // A write here that made or activated a version of the pinned preset ("Saved as v4", "Use v2") is what the
      // next runs use: the pin gives way, so runs never keep an older version while the page says the new one is live.
      const after = pinnedVersions(entryId);
      if (before !== undefined && after !== undefined && after.presetId === before.presetId
        && (after.active !== before.active || after.latest !== before.latest)) { writePin(entryId, undefined); update(entryId, {}); }
    }
  }, [connection, entryId]);
  return {
    catalog, hidden: catalog === undefined ? EMPTY.hidden : current.hidden, problem: current.problem, refused: current.refused, refuse, own: ownChoice(entryId, catalog), chosen, choose, version, chooseVersion, write,
    versionGone: chosen !== null && pin?.exists === false ? `Version ${pin.version} of ${chosen.name} no longer exists, so the active version is used.` : undefined,
    ref: refOf(catalog, chosen, version)
  };
}

const refOf = (catalog: StudioPresetCatalog | undefined, chosen: StudioPreset | null, version: number | null): StudioPresetRef | null | undefined =>
  catalog === undefined ? undefined : chosen === null ? null : version === null ? { id: chosen.id } : { id: chosen.id, version };

/** Whether this person chose a preset, a version or the entry as written here. One that is gone is no choice any more, once the catalog says so. */
function ownChoice(entryId: string, catalog: StudioPresetCatalog | undefined): boolean {
  const choice = readChoice(entryId);
  if (choice === "" || (choice !== undefined && choice !== FOLLOW && (catalog === undefined || catalog.presets.some((preset) => preset.id === choice)))) return true;
  return catalog === undefined ? pinFor(entryId) !== undefined : presetNow(entryId, catalog)[1] !== null;
}

/** The same without a view, as this page has read it. */
export function presetsNow(entryId: string): Pick<PresetControls, "catalog" | "problem" | "chosen" | "version" | "ref"> & { readonly own: boolean } {
  const catalog = catalogNow(entryId), [chosen, version] = presetNow(entryId, catalog);
  return { catalog, problem: state().get(entryId)?.problem, own: ownChoice(entryId, catalog), chosen, version, ref: refOf(catalog, chosen, version) };
}

/** The remembered choice when that preset still exists, else the entry's default (null: as written). */
function chosenOf(entryId: string, catalog: StudioPresetCatalog | undefined, remembered = readChoice(entryId)): StudioPreset | null {
  if (catalog === undefined) return null;
  if (remembered === "") return null;
  const id = remembered !== undefined && catalog.presets.some((preset) => preset.id === remembered) ? remembered : catalog.defaultPresetId;
  return catalog.presets.find((preset) => preset.id === id) ?? null;
}

// The choice per person and entry, in this browser only: a preset id, "" for as written, or nothing (follow the default).
function readChoice(entryId: string): string | undefined {
  const chosen = choices().get(entryId);
  if (chosen !== undefined) return chosen;
  try { return window.localStorage.getItem(CHOICE_KEY(entryId)) ?? undefined; } catch { return undefined; }
}

function writeChoice(entryId: string, presetId: string | null): void {
  choices().set(entryId, presetId ?? "");
  try { window.localStorage.setItem(CHOICE_KEY(entryId), presetId ?? ""); } catch { /* a per-viewer convenience; fine without */ }
}

/** The pinned preset's active and latest versions as the catalog has them now; undefined when nothing is pinned. */
function pinnedVersions(entryId: string): { readonly presetId: string; readonly active: number; readonly latest: number } | undefined {
  const pin = pinFor(entryId);
  const preset = pin === undefined ? undefined : state().get(entryId)?.catalog?.presets.find((item) => item.id === pin.presetId);
  return preset === undefined ? undefined : { presetId: preset.id, active: preset.activeVersion, latest: preset.latestVersion };
}

/** The version pinned for this preset, and whether it still exists; none when nothing is pinned for it. */
function pinOf(entryId: string, preset: StudioPreset): { readonly version: number; readonly exists: boolean } | undefined {
  const pin = pinFor(entryId);
  if (pin === undefined || pin.presetId !== preset.id) return undefined;
  return { version: pin.version, exists: preset.versions.some((item) => item.version === pin.version) };
}

/**
 * The entry's pin, read one way everywhere: what this page set wins, a cleared pin (null) included, so a cleared pin never
 * falls back to a value the browser kept from before; only an entry this page has not touched reads the kept value.
 */
function pinFor(entryId: string): { readonly presetId: string; readonly version: number } | undefined {
  return pins().has(entryId) ? pins().get(entryId) ?? undefined : readPin(entryId);
}

const PIN_KEY = (entryId: string, who = personKey()) => `omega-studio-preset-version${who}:${entryId}`;

// Kept in this browser like the preset choice: "<preset id>@<version>", or "" for none.
function readPin(entryId: string, who = personKey()): { readonly presetId: string; readonly version: number } | undefined {
  let text: string | null = null;
  try { text = window.localStorage.getItem(PIN_KEY(entryId, who)); } catch { return undefined; }
  const at = text?.lastIndexOf("@") ?? -1;
  const tail = text === null || at < 1 ? "" : text.slice(at + 1);
  const version = /^[1-9][0-9]{0,8}$/.test(tail) ? Number(tail) : NaN;
  return text !== null && Number.isSafeInteger(version) && version > 0 ? { presetId: text.slice(0, at), version } : undefined;
}

function writePin(entryId: string, pin: { readonly presetId: string; readonly version: number } | undefined): void {
  pins().set(entryId, pin ?? null);
  try {
    window.localStorage.setItem(PIN_KEY(entryId), pin === undefined ? "" : `${pin.presetId}@${pin.version}`);
  } catch { /* a per-viewer convenience; fine without */ }
}

type PresetInUse = readonly [preset: StudioPreset | null, version: number | null];

/** The entry's presets as this page holds them; undefined before they are read. */
export const catalogNow = (entryId: string): StudioPresetCatalog | undefined => state().get(entryId)?.catalog;

/** The preset that this person's runs go out with, and the version it is pinned to. */
export function presetNow(entryId: string, catalog: StudioPresetCatalog | undefined): PresetInUse {
  const chosen = chosenOf(entryId, catalog), pin = chosen === null ? undefined : pinOf(entryId, chosen);
  return [chosen, pin?.exists === true ? pin.version : null];
}

/** The same as it was before choices named a person, while the one who is signed in has not chosen. */
export function presetOfNobody(entryId: string, catalog: StudioPresetCatalog): PresetInUse {
  if (personKey() === "" || readChoice(entryId) !== undefined || pinFor(entryId) !== undefined) return presetNow(entryId, catalog);
  let choice: string | undefined;
  try { choice = window.localStorage.getItem(CHOICE_KEY(entryId, "")) ?? undefined; } catch { /* nothing was kept then either */ }
  const chosen = chosenOf(entryId, catalog, choice ?? FOLLOW), pin = readPin(entryId, "");
  const pinned = chosen !== null && pin?.presetId === chosen.id && pin.version !== chosen.activeVersion && chosen.versions.some((item) => item.version === pin.version);
  return [chosen, pinned ? pin.version : null];
}

/** What stands in the picker now is this person's choice from here on. */
export function keepPreset(entryId: string): void {
  if (readChoice(entryId) === undefined) writeChoice(entryId, FOLLOW);
}
