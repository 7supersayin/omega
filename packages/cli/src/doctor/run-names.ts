// `omega doctor`: whom the runs of a served project were for, as its owner should know before callers' names are checked. One concern.
// It reads the store file of `omega serve` and its receipts, and changes nothing. The store's code loads only when there is a store.

import { existsSync } from "node:fs";
import path from "node:path";
import { ownField } from "../own-fields.js";
import { UsageError } from "../runs-remote.js";
import type { DoctorCheckResult } from "./checks.js";

export const DOCTOR_RUN_NAMES_ID = "run-names";
const DEFAULT_STORE = path.join(".omega", "serve", "studio.sqlite");

/** Takes `--store <path>` out of doctor's arguments. */
export function splitStoreArgument(args: readonly string[]): {
  readonly store?: string;
  readonly rest: readonly string[];
} {
  const at = args.findIndex((arg) => arg === "--store" || arg.startsWith("--store="));
  if (at < 0) return { rest: args };
  const isOneWord = args[at] !== "--store";
  const store = isOneWord ? args[at]!.slice("--store=".length) : args[at + 1];
  if (store === undefined || store === "" || (!isOneWord && store.startsWith("--")))
    throw new UsageError("Missing value for --store.");
  return { store, rest: [...args.slice(0, at), ...args.slice(at + (isOneWord ? 1 : 2))] };
}

const row = (measured: string): DoctorCheckResult => ({
  id: DOCTOR_RUN_NAMES_ID,
  group: "project",
  label: "whom runs are for",
  status: "warn",
  measured,
  expected:
    "names that the project's sign-in returns, or the project's own word (auth.actsForUsers in omega.studio.json)",
});

/** One row for each line; none without a store, without signed-in callers, or once the project has said who may act for users. */
export async function runNameRows(
  workspaceRoot: string,
  manifest: Record<string, unknown> | undefined,
  store?: string,
): Promise<readonly DoctorCheckResult[]> {
  const file = path.resolve(workspaceRoot, store ?? DEFAULT_STORE);
  if (!existsSync(file)) return store === undefined ? [] : [row(`no store at ${store}`)];
  const auth: unknown = manifest === undefined ? undefined : ownField(manifest, "auth");
  if (auth !== null && typeof auth === "object" && ownField(auth, "actsForUsers") === false)
    return [];
  try {
    const { storedNameNotices } = await import("./stored-names.js");
    const lines = await storedNameNotices(file);
    const read = `Read from ${store ?? DEFAULT_STORE}; omega serve also reads a run store URL and the project's memory at its first start.`;
    return lines.map((line, index) => row(index === lines.length - 1 ? `${line} ${read}` : line));
  } catch (error) {
    return [
      row(
        `${store ?? DEFAULT_STORE} could not be read: ${error instanceof Error ? error.message : String(error)}`.slice(
          0,
          300,
        ),
      ),
    ];
  }
}
