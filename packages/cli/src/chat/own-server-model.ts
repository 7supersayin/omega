import { createHash } from "node:crypto";
import { addressFor } from "../connect/own-address.js";
import type { ConnectVendor } from "../connect/store.js";
import { canChat, newestFor } from "./tui/model-order.js";

/**
 * A server at an address of the person's own has models of its own. A start that names none asks for the model Omega has always asked for
 * there, so a chat that works goes on as it is. This says what comes after the server has refused that one.
 */

/** Where the answers of one server are kept. The address itself is not written down: its path can hold a secret. */
export const ownServerPlace = (vendor: string, env: NodeJS.ProcessEnv): string =>
  placeAt(vendor, addressFor(vendor as ConnectVendor, env) ?? "");

/** The same for `who` asks at `address`, such as the code worker, whose address can come from a flag. */
export const placeAt = (who: string, address: string): string =>
  `${who} at ${createHash("sha256").update(address.replace(/\/+$/u, "")).digest("hex").slice(0, 16)}`;

/** What a server named when it was asked after a refusal, for the words that follow; an empty list where it names none. */
const named = new Map<string, readonly string[]>();

/** The models for a chat that the server named, or undefined while nobody has asked it. */
export const modelsOfOwnServer = (
  vendor: string,
  env: NodeJS.ProcessEnv,
): readonly string[] | undefined => named.get(ownServerPlace(vendor, env));

/** Up to three of these names, and how many more there are. */
export const someOf = (names: readonly string[]): string =>
  `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;

/** What the server at `place` named when it was asked last. */
export const modelsAt = (place: string): readonly string[] => named.get(place) ?? [];

/** Keeps what the server at `place` named, and returns the models for a chat among them. */
export function keepModelsOfServer(
  place: string,
  listed: readonly string[] | undefined,
): readonly string[] {
  const chats = (listed ?? []).filter(canChat);
  named.set(place, chats);
  return chats;
}

/**
 * The model to go on with, after the server refused `refused`: `standard`, Omega's default now, where the server names it or names nothing,
 * else the newest of that family, else the only one there is. Undefined where it has several that Omega does not know: a person chooses then,
 * and a script gets their names.
 */
export function nextAtOwnServer(
  place: string,
  listed: readonly string[] | undefined,
  refused: string,
  standard: string,
): string | undefined {
  const chats = keepModelsOfServer(place, listed).filter((id) => id !== refused);
  if (chats.length === 0) return standard === refused ? undefined : standard;
  if (chats.includes(standard)) return standard;
  return newestFor(chats, standard) ?? (chats.length === 1 ? chats[0] : undefined);
}
