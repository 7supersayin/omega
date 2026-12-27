/**
 * Whose yes a grant in `.omega/tool-permissions.json` is. The store also reads a plain JSON file, and one key encrypts
 * the stores of every folder, so a folder from elsewhere can bring a grant, and a copy of another project's store, or a
 * link to it, opens here. `omega permissions approve` therefore signs the grant with this machine's key for the folder
 * that the store belongs to ({@link ownerOf}). The key is the one of the base home: the profiles share the store too.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import path from "node:path";
import type { JsonObject, PermissionGrantRecord, PermissionRequestRecord } from "@omega/core";
import { approvalKey } from "./chat/approval-rules.js";
import { resolveDirectoryKey } from "./chat/directory-trust.js";
import { OMEGA_PROFILE_ENV } from "./connect/store.js";
import { ownField } from "./own-fields.js";
import { isTrustedFolder, linkedFile } from "./project-data-gate.js";

/** `here`: given in this folder on this computer. `elsewhere`: on this computer for another folder. `unknown`: not signed by this computer; `unknown-there`: nor in a store of this folder. */
export type PermissionYes = "here" | "elsewhere" | "unknown" | "unknown-there";

const PROTOCOL = "omega-permission-yes/v1";
/** The field of a grant's metadata that holds the signature: the folder's and the grant's, each 64 hex. */
const FIELD = "omegaGivenIn";
const SIGNED = /^([0-9a-f]{64})([0-9a-f]{64})$/u;
/**
 * What the grant's half says: that the Omega home noted the grant as well, until it is used or revoked
 * (`own-permission-grants.ts`), or, from a version that noted none, only whose yes it is.
 */
const NOTED = "noted grant";
const NOT_NOTED = "grant";

const hmac = (key: Buffer, ...parts: readonly string[]): string =>
  createHmac("sha256", key)
    .update(JSON.stringify([PROTOCOL, ...parts]))
    .digest("hex");

/** Everything that decides which calls the grant covers, and with which arguments they run. */
function covered(grant: PermissionGrantRecord): string {
  return JSON.stringify([
    grant.id,
    grant.requestId,
    grant.toolName,
    grant.agentId,
    ownField(grant, "userId") ?? null,
    ownField(grant, "workspaceId") ?? null,
    grant.sessionId,
    grant.duration,
    grant.permissions,
    ownField(grant, "argumentScope") ?? null,
    ownField(grant, "arguments") ?? null,
    ownField(grant, "matchKeys") ?? null,
    ownField(grant, "matchPatterns") ?? null,
    ownField(grant, "approvedArguments") ?? null,
    ownField(grant, "expiresAt") ?? null,
  ]);
}

const folderHalf = (key: Buffer, folder: string): string =>
  hmac(key, "folder", resolveDirectoryKey(folder));

const baseHome = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...env,
  [OMEGA_PROFILE_ENV]: "",
});

const same = (one: string, other: string): boolean =>
  one.length === other.length && timingSafeEqual(Buffer.from(one), Buffer.from(other));

/** What `key` signed in `grant`. Undefined when it did not, or when the grant was changed since. */
function signatureOf(
  grant: PermissionGrantRecord,
  key: Buffer | undefined,
): { readonly folder: string; readonly noted: boolean } | undefined {
  const metadata: JsonObject = ownField(grant, "metadata") ?? {};
  const value = Object.hasOwn(metadata, FIELD) ? metadata[FIELD] : undefined;
  const [, folder, rest] = (typeof value === "string" && SIGNED.exec(value)) || [];
  if (key === undefined || folder === undefined || rest === undefined) return undefined;
  const says = (what: string): boolean => same(rest, hmac(key, what, folder, covered(grant)));
  const noted = says(NOTED);
  return noted || says(NOT_NOTED) ? { folder, noted } : undefined;
}

/** This computer signed `grant` and noted it in the Omega home that gave it, which can be another copy of this one. */
export function permissionYesWasNoted(
  grant: PermissionGrantRecord,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return signatureOf(grant, approvalKey(baseHome(env)))?.noted === true;
}

/**
 * Whose the store at `storePath` is: the folder an approval in it is signed for, and those whose signature counts here. A worktree and its checkout share one
 * store by a link that git does not have. `isAnothers`: a link leads to it that says nothing about whose approvals are in it.
 */
function ownerOf(storePath: string, env: NodeJS.ProcessEnv) {
  const omega = path.dirname(path.resolve(storePath));
  const project = path.basename(omega) === ".omega" ? path.dirname(omega) : omega;
  const linked = linkedFile(storePath, env);
  const isAnothers = linked?.because !== undefined;
  const shared = linked === undefined || isAnothers ? [] : linked.sameProject;
  return { project, signFor: shared[0] ?? project, folders: [project, ...shared], isAnothers };
}

/** Tells whose yes a grant read from the store at `storePath` is. Whose the store is, is asked once, here. */
export function permissionYesIn(
  storePath: string,
  env: NodeJS.ProcessEnv = process.env,
): (grant: PermissionGrantRecord) => PermissionYes {
  const { folders, isAnothers } = ownerOf(storePath, env);
  // What nobody signed also needs the trust of the checkout that the store is in.
  const mayCount =
    !isAnothers && folders.every((one) => one === folders[0] || isTrustedFolder(one, env));
  const unsigned = mayCount ? "unknown" : "unknown-there";
  let key: Buffer | undefined;
  return (grant) => {
    key ??= approvalKey(baseHome(env)); // the first approval makes it, also while a run waits
    const madeWith = key;
    const yes = signatureOf(grant, madeWith);
    if (madeWith === undefined || yes === undefined) return unsigned;
    const isHere = folders.some((one) => same(yes.folder, folderHalf(madeWith, one)));
    return isHere ? "here" : "elsewhere";
  };
}

/**
 * The field of a request's metadata with the folder that asked, for a store that a link leads to and that this folder does not share: its own project puts
 * questions there too, and a person has to see whose one is.
 */
export const ASKED_IN = "omegaAskedIn";

/** The folder to write down for a question in the store at `storePath`; undefined for a store of this folder. */
export function folderToNote(
  storePath: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const { project, isAnothers } = ownerOf(storePath, env);
  return isAnothers ? resolveDirectoryKey(project) : undefined;
}

/** The folder that asked, where it was written down. */
export function askedIn(request: PermissionRequestRecord | undefined): string | undefined {
  const metadata: JsonObject = (request && ownField(request, "metadata")) ?? {};
  const folder = Object.hasOwn(metadata, ASKED_IN) ? metadata[ASKED_IN] : undefined;
  return typeof folder === "string" ? folder : undefined;
}

/** Whether an approval given in the store at `storePath` counts in `folder`. */
export function approvalReaches(
  storePath: string,
  folder: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return ownerOf(storePath, env).folders.some((one) => resolveDirectoryKey(one) === folder);
}

/**
 * Signs a grant that a person gives with the store at `storePath`, for the folder of that store. The Omega home has to
 * hold its note already (`OwnPermissionStore`), and it is signed before it is written, so that a run that waits never
 * reads it unsigned.
 */
export function permissionYesSigner(
  storePath: string,
  env: NodeJS.ProcessEnv = process.env,
): (grant: PermissionGrantRecord) => PermissionGrantRecord {
  return (grant) => {
    const key = approvalKey(baseHome(env), "make")!;
    const folder = folderHalf(key, ownerOf(storePath, env).signFor);
    // As the file will hold it: that is what a run reads.
    const saved = JSON.parse(JSON.stringify(grant)) as PermissionGrantRecord;
    const made = `${folder}${hmac(key, NOTED, folder, covered(saved))}`;
    return { ...grant, metadata: { ...(ownField(grant, "metadata") ?? {}), [FIELD]: made } };
  };
}
