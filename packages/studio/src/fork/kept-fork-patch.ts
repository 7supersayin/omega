// The edits of a fork, with each part that came back as Studio showed it, hidden, put back: one concern, pure. An operation names a
// place in a step's output. A value with "[redacted]" in it is read beside what stands at that place (kept-hidden.ts). One operation on
// a part of a list's entry is taken at its word, but not one that puts there what another entry shows: the word stands for that one's
// value. Several can come from comparing two lists place by place: with the first of two entries taken out, the second one's name lands
// beside the first one's key. Nobody can tell the two apart, so such a patch is refused. An entry that comes back whole with the word in
// it says itself whose value it keeps, unless one with a hidden value is gone and it reads as near to that one.

import { isDeepStrictEqual } from "node:util";
import type { JsonObject, JsonValue } from "@omega/core";
import {
  type StudioForkPatch,
  type StudioForkPatchOperation,
  StudioProtocolError,
} from "@omega/studio-protocol";
import { redactStudioValue, type StudioSecretSet } from "../http/redaction.js";
import { type HiddenPath, holdsHidden } from "./hidden-parts.js";
import { channelBefore, entryWords, hidesAny, withKeptHidden } from "./kept-hidden.js";

type Patch = readonly StudioForkPatchOperation[] | StudioForkPatch;

/**
 * `patch` at a checkpoint that holds `at` (undefined: one that Studio cannot read here). `reducerOf` names the reducer of a declared
 * channel; without it the edits are of a graph in a process of its own, whose values stand under `values`.
 */
export function forkPatchWithKeptHidden(
  patch: Patch,
  at: JsonObject | undefined,
  reducerOf: ((channel: string) => unknown) | undefined,
  secrets: StudioSecretSet | undefined,
): Patch {
  if (secrets === undefined || secrets.forms().length === 0) return patch;
  if (at !== undefined && !hidesAny(at, secrets)) return patch;
  const outputs = objectAt(at, "nodes");
  const nodes = (operations: readonly StudioForkPatchOperation[]) =>
    keptOperations(operations, outputs, secrets);
  if (Array.isArray(patch)) return nodes(patch);
  const { nodes: edits, state } = patch as StudioForkPatch;
  const held = objectAt(at, reducerOf === undefined ? "values" : "state");
  return {
    ...(edits === undefined ? {} : { nodes: nodes(edits) }),
    ...(state === undefined
      ? {}
      : {
          state: state.map(({ channel, update }) => {
            const before = channelBefore(
              held,
              channel,
              reducerOf === undefined ? "last" : reducerOf(channel),
            );
            const whose = (at: HiddenPath) => entryWords(update, at, secrets);
            return { channel, update: withKeptHidden(channel, update, before, secrets, whose) };
          }),
        }),
  };
}

function keptOperations(
  operations: readonly StudioForkPatchOperation[],
  outputs: JsonObject,
  secrets: StudioSecretSet,
): StudioForkPatchOperation[] {
  const now = new Map<string, JsonValue | undefined>();
  /** The values that came with the word in them. */
  const said = new Set<unknown>();
  const kept = operations.map((operation) => {
    const { nodeId, op, path, value } = operation;
    const output = now.has(nodeId) ? now.get(nodeId) : ownPart(outputs, nodeId);
    const at = path
      .split("/")
      .slice(1)
      .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
    let edited = operation;
    if (value !== undefined && holdsHidden(value)) {
      const before =
        op === "add" && Array.isArray(partAt(output, at.slice(0, -1))) && at.length > 0;
      const name = [nodeId, ...at].join(".");
      const asSent = output === undefined ? undefined : applied(output, at, operation);
      const whose = (rest: HiddenPath) =>
        asSent === undefined
          ? entryWords(value, rest, secrets)
          : entryWords(asSent, [...at, ...rest], secrets);
      const part =
        before || isOfAnother(value, [output, ownPart(outputs, nodeId)], at, secrets)
          ? undefined
          : partAt(output, at);
      edited = { ...operation, value: withKeptHidden(name, value, part, secrets, whose) };
      said.add(edited.value);
    }
    now.set(nodeId, output === undefined ? undefined : applied(output, at, edited));
    return edited;
  });
  for (const [nodeId, output] of now) {
    const place = mixedEntry(ownPart(outputs, nodeId), output, [nodeId], secrets, said);
    if (place === undefined) continue;
    throw new StudioProtocolError(
      "invalid_request",
      `${entryWords(output!, place.slice(1), secrets)}${place.join(".")} would keep its hidden value while other entries of its list change too, so it may belong to another one. Change one entry at a time, or type the values.`,
      422,
      { field: "patch", nodeId },
    );
  }
  return kept;
}

/**
 * Whether `value`, sent for `at`, reads nearer to what another entry of a list shows there than to what stands at `at`: in the output as the
 * operations before left it, or as it was before them all, since an entry can be sent again after it was taken out.
 */
function isOfAnother(
  value: JsonValue,
  outputs: readonly (JsonValue | undefined)[],
  at: HiddenPath,
  secrets: StudioSecretSet,
): boolean {
  const shown = outputs.map((output) => redactStudioValue(output, secrets));
  const own = apart(partAt(shown[0], at), value);
  return at.some((_key, index) => {
    const rest = at.slice(index + 1);
    return shown
      .map((output) => partAt(output, at.slice(0, index)))
      .some(
        (list) =>
          Array.isArray(list) && list.some((entry) => apart(partAt(entry, rest), value) < own),
      );
  });
}

/** In how many parts two values differ. */
function apart(one: JsonValue | undefined, other: JsonValue | undefined): number {
  if (isDeepStrictEqual(one, other)) return 0;
  if (typeof one !== "object" || typeof other !== "object" || one === null || other === null)
    return 1;
  if (Array.isArray(one) !== Array.isArray(other)) return 1;
  const keys = new Set([...Object.keys(one), ...Object.keys(other)]);
  return [...keys].reduce((sum, key) => sum + apart(partAt(one, [key]), partAt(other, [key])), 0);
}

/** The first entry of a list that keeps a hidden value unsaid and changes beside it, while another entry of the list changes or goes. */
function mixedEntry(
  before: JsonValue | undefined,
  after: JsonValue | undefined,
  at: HiddenPath,
  secrets: StudioSecretSet,
  said: ReadonlySet<unknown>,
): HiddenPath | undefined {
  if (before === undefined || after === undefined || isDeepStrictEqual(before, after))
    return undefined;
  if (Array.isArray(before) && Array.isArray(after)) {
    const changed = before.flatMap((entry, index) =>
      isDeepStrictEqual(entry, after[index]) ? [] : [index],
    );
    const [shown, now] = [redactStudioValue(before, secrets), redactStudioValue(after, secrets)];
    const isOneGone = now.filter(holdsHidden).length < shown.filter(holdsHidden).length;
    const isSaid = (index: number) =>
      said.has(after[index]) &&
      !(
        isOneGone &&
        changed.some(
          (other) =>
            other !== index &&
            holdsHidden(shown[other]) &&
            apart(shown[other], now[index]) <= apart(shown[index], now[index]),
        )
      );
    // An entry that stands elsewhere now, with all that it had, is no mixture.
    const mixed = changed.find(
      (index) =>
        !isSaid(index) &&
        keepsHidden(before[index]!, after[index], secrets) &&
        !before.some((entry) => isDeepStrictEqual(entry, after[index])),
    );
    if (mixed !== undefined && changed.length > 1) return [...at, mixed];
  }
  if (typeof before !== "object" || before === null) return undefined;
  for (const [key, part] of Object.entries(before)) {
    const found = mixedEntry(part, partAt(after, [key]), [...at, key], secrets, said);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Whether a hidden text of `before`, or a hidden name of one, still stands at its place in `after`. */
function keepsHidden(
  before: JsonValue,
  after: JsonValue | undefined,
  secrets: StudioSecretSet,
): boolean {
  if (typeof before === "string") return before === after && hidesAny(before, secrets);
  return (
    typeof before === "object" &&
    before !== null &&
    Object.entries(before).some(
      ([key, part]) =>
        (hidesAny({ [key]: null }, secrets) && partAt(after, [key]) !== undefined) ||
        keepsHidden(part, partAt(after, [key]), secrets),
    )
  );
}

/** `value` after one operation at `at`; as it was where the place is not there (the fork's planner refuses that). */
function applied(
  value: JsonValue,
  at: readonly string[],
  operation: StudioForkPatchOperation,
): JsonValue {
  const [key, ...rest] = at;
  const { op, value: next = null } = operation;
  if (key === undefined) return op === "remove" ? value : next;
  if (Array.isArray(value)) {
    const index = key === "-" ? value.length : Number(key);
    if (rest.length > 0)
      return value.map((item, place) => (place === index ? applied(item, rest, operation) : item));
    const others = value.slice(op === "add" ? index : index + 1);
    return [...value.slice(0, index), ...(op === "remove" ? [] : [next]), ...others];
  }
  if (typeof value !== "object" || value === null) return value;
  const part = ownPart(value, key);
  if (rest.length > 0 && part === undefined) return value;
  const others = Object.entries(value).filter(([name]) => name !== key);
  return Object.fromEntries(
    rest.length === 0 && op === "remove"
      ? others
      : [...others, [key, rest.length === 0 ? next : applied(part!, rest, operation)]],
  );
}

function partAt(value: JsonValue | undefined, at: HiddenPath): JsonValue | undefined {
  return at.reduce<JsonValue | undefined>(
    (part, key) =>
      typeof part === "object" && part !== null && Object.hasOwn(part, key)
        ? (part as JsonObject)[key]
        : undefined,
    value,
  );
}

const ownPart = (value: JsonObject, key: string): JsonValue | undefined =>
  Object.hasOwn(value, key) ? value[key] : undefined;

function objectAt(value: JsonObject | undefined, key: string): JsonObject {
  const part = value === undefined ? undefined : ownPart(value, key);
  return typeof part === "object" && part !== null && !Array.isArray(part) ? part : {};
}
