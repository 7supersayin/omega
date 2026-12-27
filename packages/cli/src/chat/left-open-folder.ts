import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownField } from "../own-fields.js";
import { replaceFileSync } from "../replace-file.js";
import { withFileLock } from "./directory-trust-lock.js";
import { directoryTrustStorePath, resolveDirectoryKey } from "./directory-trust.js";

/**
 * Folders whose question was left open by a message, start after start. Who writes a message there wants to work, and asking at every
 * start would teach people to skip the question. So after {@link LEFT_OFTEN} times nobody is asked: Omega asks before it does more than read, as
 * without an answer, and `/trust` gives one. It is asked again when the folder brings something else than files to read that was not there.
 *
 * The file only decides whether a question comes. It never trusts a folder, so it carries no seal. The first screen reads it: nothing heavy
 * is imported here.
 */
export const LEFT_OFTEN = 2;

interface LeftOpen {
  readonly times: number;
  /** What the folder brought then, as one number ({@link bringsNow}). */
  readonly brings: string;
}
interface Folder {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
}
/** The file keeps the latest folders, so it does not grow for ever. */
const KEPT_FOLDERS = 500;

export const leftOpenPath = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(path.dirname(directoryTrustStorePath(env)), "left-open.json");

function readAll(env: NodeJS.ProcessEnv): Readonly<Record<string, LeftOpen>> {
  try {
    const raw: unknown = JSON.parse(readFileSync(leftOpenPath(env), "utf8"));
    const folders =
      raw === null || typeof raw !== "object"
        ? undefined
        : ownField(raw as Record<string, unknown>, "folders");
    if (folders === null || typeof folders !== "object") return {};
    return Object.fromEntries(
      Object.entries(folders).filter(
        ([, one]) => typeof one?.times === "number" && typeof one.brings === "string",
      ),
    );
  } catch {
    return {}; // missing or damaged: the question comes
  }
}

const leftOpen = ({ workspaceRoot, env = process.env }: Folder): LeftOpen | undefined =>
  ownField(readAll(env), resolveDirectoryKey(workspaceRoot));

/** Whether the question was left open there so often that a start does not ask, as long as the folder brings what it brought. */
export const isLeftOpen = (folder: Folder): boolean => (leftOpen(folder)?.times ?? 0) >= LEFT_OFTEN;

/** Whether this start does not ask. */
export async function staysUnasked(folder: Folder): Promise<boolean> {
  return isLeftOpen(folder) && leftOpen(folder)?.brings === (await bringsNow(folder));
}

/** A message was written at the question of a start, and nothing was decided. */
export async function noteLeftOpen(folder: Folder): Promise<void> {
  const brings = await bringsNow(folder);
  const before = leftOpen(folder);
  save(folder, { times: before?.brings === brings ? before.times + 1 : 1, brings });
}

/** `/trust reset`: the next start asks again. */
export function forgetLeftOpen(folder: Folder): void {
  if (leftOpen(folder) !== undefined) save(folder, undefined);
}

function save({ workspaceRoot, env = process.env }: Folder, entry: LeftOpen | undefined): void {
  const file = leftOpenPath(env),
    directory = resolveDirectoryKey(workspaceRoot);
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    withFileLock(`${file}.lock`, () => {
      const others = Object.entries(readAll(env)).filter(([name]) => name !== directory);
      const folders = Object.fromEntries(
        [...others, ...(entry === undefined ? [] : [[directory, entry] as const])].slice(
          -KEPT_FOLDERS,
        ),
      );
      const temporary = `${file}.tmp-${process.pid.toString(36)}`;
      writeFileSync(temporary, `${JSON.stringify({ version: 1, folders })}\n`, { mode: 0o600 });
      replaceFileSync(temporary, file);
    });
  } catch {
    // not saved: the next start asks once more
  }
}

/** What the folder brings besides instruction files and skills, which are only read. */
async function bringsNow(folder: Folder): Promise<string> {
  const [{ buildDirectoryTrustInventory }, { reviewFolder }, { usedAfterYes }] = await Promise.all([
    import("./directory-trust-inventory.js"),
    import("./folder-review.js"),
    import("./trust-answer-kept.js"),
  ]);
  const { groups } = await buildDirectoryTrustInventory(folder);
  const does = groups
    .filter(({ kind }) => kind !== "instructions" && kind !== "skills")
    .map(({ kind, items }) => [kind, items]);
  const starts = reviewFolder(folder).things.map(({ id, digest }) => [id, digest]);
  return createHash("sha256")
    .update(JSON.stringify([does, starts, usedAfterYes(folder.workspaceRoot, folder.env)]))
    .digest("hex");
}
