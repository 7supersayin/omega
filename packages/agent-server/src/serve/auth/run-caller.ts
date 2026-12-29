// Who starts the runs of a request, as the front tells Studio: one concern. Which names count for a caller is Studio's
// (packages/studio/src/names), with what the sign-in returned and what the project's auth handlers said of the caller.

import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { holdServeRunCaller, releaseServeRunCaller } from "@omega/studio";
import { parseStudioProjectManifest } from "@omega/studio-protocol";
import { decodeProjectText } from "../../project-text.js";
import type { ServeAuthDecision, ServePrincipal } from "./actions.js";

/** The private header Studio reads the caller from. */
const RUN_CALLER_HEADER = "x-omega-run-caller";
/** How long a key is held after the client's answer has ended: a background start may still be reading it. */
const RELEASE_AFTER_MS = 60_000;

/** The operations that start a run for somebody, or open what a run remembers of somebody. */
const FOR_SOMEBODY: ReadonlySet<string> = new Set([
  "createRun",
  "createRunStream",
  "createRunBatch",
  "createThreadRun",
  "createThreadRunStream",
  "sendChatMessage",
  "editChatMessage",
  "retryChatReply",
  "rerunRun",
  "forkRun",
  "updateThreadState",
  "copyThread",
  "createThread",
  "getRunMemory",
  "createRunMemory",
  "updateRunMemory",
  "deleteRunMemory",
]);

/** `false` when the project says that callers who signed in run only for themselves (`auth.actsForUsers`); undefined when it says nothing. */
export async function projectActsForUsers(projectPath: string): Promise<false | undefined> {
  const isFolder = (await stat(projectPath)).isDirectory();
  const manifest = isFolder ? path.join(projectPath, "omega.studio.json") : projectPath;
  if (!existsSync(manifest)) return undefined;
  const text = decodeProjectText(await readFile(manifest));
  return parseStudioProjectManifest(JSON.parse(text)).auth?.actsForUsers;
}

/** What the handlers said of a request's principal in every such decision. The front makes one principal per request. */
const said = new WeakMap<ServePrincipal, { readonly actsForUsers: boolean | undefined }>();

/** Notes what a handler's decision says: `false` from one decides, `true` counts only when every one gave it. */
export function noteRunCallerDecision(
  principal: ServePrincipal,
  operationId: string,
  decision: ServeAuthDecision,
): void {
  if (!FOR_SOMEBODY.has(operationId)) return;
  const given =
    decision.allow && Object.hasOwn(decision, "actsForUsers") ? decision.actsForUsers : undefined;
  const now = typeof given === "boolean" ? given : undefined;
  const before = said.get(principal);
  const isEither = before?.actsForUsers === false || now === false;
  const agreed = before === undefined || before.actsForUsers === now ? now : undefined;
  said.set(principal, { actsForUsers: isEither ? false : agreed });
}

/** Whether the handlers let this request's caller act for users; undefined when they did not say. */
export const mayActForUsers = (principal: ServePrincipal): boolean | undefined =>
  said.get(principal)?.actsForUsers;

/** The principal of each admitted request, for the mounts and the proxy that send its calls to Studio. */
export const serveRunCallers = new WeakMap<IncomingMessage, ServePrincipal>();
const keys = new WeakMap<ServePrincipal, string[]>();

/** Names the caller of an admitted request to Studio for as long as the request lasts. */
export function admitRunCaller(
  req: IncomingMessage,
  res: ServerResponse,
  principal: ServePrincipal,
): void {
  serveRunCallers.set(req, principal);
  if (!isCaller(principal)) return;
  res.once("close", () => {
    setTimeout(() => {
      for (const key of keys.get(principal) ?? []) releaseServeRunCaller(key);
      keys.delete(principal);
    }, RELEASE_AFTER_MS).unref();
  });
}

const isCaller = (principal: ServePrincipal): boolean =>
  principal.kind === "user" || principal.kind === "dispatch";

/** The private header that names a signed-in caller to Studio; none for the token, the service identity and channels. */
export function runCallerHeader(
  principal: ServePrincipal | undefined,
): Readonly<Record<string, string>> {
  if (principal === undefined || (principal.kind !== "user" && principal.kind !== "dispatch"))
    return {};
  const attributes =
    principal.kind === "user" && Object.hasOwn(principal, "attributes")
      ? principal.attributes
      : undefined;
  const key = holdServeRunCaller({
    kind: principal.kind,
    id: principal.id,
    attributes,
    actsForUsers: mayActForUsers(principal),
  });
  keys.set(principal, [...(keys.get(principal) ?? []), key]);
  return { [RUN_CALLER_HEADER]: key };
}
