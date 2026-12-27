// Whom a run may be for when somebody signed in to `omega serve` starts it: one concern, for every way a run starts, goes on in a
// copy or shows its memory. The front says who the caller is, in a private header; names/names.ts says which names count for that
// caller. The deployment token, the platform's service identity, channels and schedules send no caller: what they send is taken
// as before.

import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentWorkflowRunInput, JsonObject } from "@omega/core";
import { StudioProtocolError } from "@omega/studio-protocol";
import { rightFor } from "../names/evidence.js";
import { namesOf } from "../names/names.js";
import type { StudioRouteContext } from "../routes/route.js";
import { studioReceiptActor } from "./receipt-actor.js";

/** Serve's private header: the key under which the front holds the caller of this request. Never taken from a client. */
export const SERVE_RUN_CALLER_HEADER = "x-omega-run-caller";
/** The key of a run's metadata under which its tools read who signed in to start it. The server alone writes it. */
export const CALLER_METADATA_KEY = "omega:caller";

/** A caller that signed in, as the front authenticated it. */
export interface ServeRunCaller {
  readonly kind: "user" | "dispatch";
  readonly id: string;
  /** What the project's sign-in returned beside the id. */
  readonly attributes?: unknown;
  /** What the project's auth handler said: whether this caller may say whom its runs are for. */
  readonly actsForUsers?: boolean | undefined;
}

type SignedIn = Pick<ServeRunCaller, "kind" | "id">;
type CallerContext = Pick<StudioRouteContext, "req" | "state" | "tokenAccepted">;

// The front and Studio are one process, so a caller travels by a key: a sign-in may return more than a header holds.
const held = new Map<string, { readonly caller: ServeRunCaller; readonly at: number }>();
const HELD_MS = 15 * 60_000;

/** Holds `caller` for a request that the front sends to Studio; the header names it by the returned key. */
export function holdServeRunCaller(caller: ServeRunCaller): string {
  const now = Date.now();
  for (const [key, { at }] of held) {
    if (now - at < HELD_MS) break;
    held.delete(key);
  }
  const key = randomBytes(18).toString("base64url");
  held.set(key, { caller, at: now });
  return key;
}

/** Ends what {@link holdServeRunCaller} began, once the request has its answer. */
export function releaseServeRunCaller(key: string): void {
  held.delete(key);
}

const own = (value: object, key: string): unknown =>
  Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
const textOf = (value: object, key: string): string | undefined => {
  const text = own(value, key);
  return typeof text === "string" ? text : undefined;
};

/** The values of one request header, each time it was sent. */
function headerValues({ rawHeaders = [] }: StudioRouteContext["req"], name: string): string[] {
  return rawHeaders.filter(
    (_, index) => index % 2 === 1 && rawHeaders[index - 1]!.toLowerCase() === name,
  );
}

/**
 * Who signed in to send this request; undefined for a caller that is no person. One that cannot be read is refused. A front
 * that names only the receipt's actor still names the caller, without what the sign-in returned.
 */
export function studioRunCaller({
  req,
  state,
  tokenAccepted,
}: CallerContext): ServeRunCaller | undefined {
  if (state.identity?.mode !== "serve" || tokenAccepted !== true) return undefined;
  const values = headerValues(req, SERVE_RUN_CALLER_HEADER);
  if (values.length === 0) {
    const actors = headerValues(req, "x-omega-actor");
    if (!actors.some((actor) => /^(?:user|dispatch)\b/.test(actor))) return undefined;
    const actor = studioReceiptActor({ req, state });
    if (actor.startsWith("dispatch:")) return { kind: "dispatch", id: actor };
    if (/^user:./.test(actor)) return { kind: "user", id: actor.slice("user:".length) };
  }
  const caller = values.length === 1 ? held.get(values[0]!)?.caller : undefined;
  if (caller !== undefined) return caller;
  throw new StudioProtocolError(
    "forbidden",
    "This server cannot tell who signed in for this request; send it again.",
    403,
  );
}

const REFUSED = {
  userId: `This server takes a userId only when the project's sign-in returns it for you. Leave userId out, or send the id you signed in with. For another name of yours, such as an e-mail address, let authenticate return it too, for example as attributes.email.`,
  workspaceId: `This server takes a workspaceId only when the project's sign-in returns it for you. Leave workspaceId out, or let authenticate return it, for example as attributes.workspaceId.`,
  sessionId: "This run has a session outside its thread that is not yours.",
} as const;
/** The same words whether the name is somebody's or nobody's, with the way out for a person and for a program. */
const refused = (field: keyof typeof REFUSED, { id }: ServeRunCaller): StudioProtocolError =>
  new StudioProtocolError(
    "forbidden",
    `${REFUSED[field]} A program that runs for other people needs the word of the project's auth handlers for runs and threads: ${rightFor(id)}`,
    403,
    { field },
  );

/** Whom a run is for, as its request or its stored input says. */
type Whom = Pick<AgentWorkflowRunInput, "userId" | "workspaceId" | "sessionId">;

export interface RunCallerOptions {
  /** The request repeats a stored run (a rerun, a fork, a state edit): a name that is not the caller's gives way to the caller's id. */
  readonly isStored?: boolean;
  /** A bridge's process gets no userId, workspaceId or Omega memory: what is sent stays a label. */
  readonly isBridge?: boolean;
}

/** A new run's request as this request's caller may start it, before anything starts. */
export async function requestForCaller<T extends Whom>(
  context: CallerContext,
  threadId: string | null,
  request: T,
  { isStored = false, isBridge = false }: RunCallerOptions = {},
): Promise<{ readonly caller: ServeRunCaller | undefined; readonly request: T }> {
  const caller = studioRunCaller(context);
  if (isBridge) return { caller, request };
  const names = namesOf(context.state.devStore);
  const sent = textOf(request, "sessionId");
  const outside = sent === undefined || sent === threadId ? undefined : sent;
  if (caller === undefined || (await names.takesAsSent(caller))) {
    if (outside !== undefined) await names.noteSession(outside);
    return { caller, request };
  }
  const userId = textOf(request, "userId");
  const workspaceId = textOf(request, "workspaceId");
  const isTheirs = userId === undefined || (await names.mayNameUser(caller, userId));
  if (!isTheirs && !isStored) throw refused("userId", caller);
  if (workspaceId !== undefined && !(await names.mayNameWorkspace(caller, workspaceId)))
    throw refused("workspaceId", caller);
  return {
    caller,
    request: {
      ...request,
      ...(isTheirs ? {} : { userId: caller.id }),
      ...(outside === undefined ? {} : { sessionId: await names.sessionFor(caller, outside) }),
    },
  };
}

/** Whether this request's caller may name `userId` for a run. */
export async function mayNameUser(context: CallerContext, userId: string): Promise<boolean> {
  const caller = studioRunCaller(context);
  return (
    caller === undefined || (await namesOf(context.state.devStore).mayNameUser(caller, userId))
  );
}

/** Refuses to open the memory of a stored run that is for somebody else. */
export async function assertStoredRunIsForCaller(
  context: CallerContext,
  input: Whom,
  threadId: string | null,
): Promise<void> {
  const caller = studioRunCaller(context);
  const names = namesOf(context.state.devStore);
  if (caller === undefined || (await names.takesAsSent(caller))) return;
  const userId = textOf(input, "userId");
  const workspaceId = textOf(input, "workspaceId");
  const sessionId = textOf(input, "sessionId");
  if (userId !== undefined && !(await names.mayNameUser(caller, userId)))
    throw refused("userId", caller);
  if (workspaceId !== undefined && !(await names.mayNameWorkspace(caller, workspaceId)))
    throw refused("workspaceId", caller);
  if (
    sessionId !== undefined &&
    sessionId !== threadId &&
    !(await names.ownsSession(caller, sessionId))
  )
    throw refused("sessionId", caller);
}

/** The input an open run goes on with in a copy that this request's caller makes: the copy is the copier's. Undefined: as it is. */
export async function openRunInCopy(
  context: CallerContext,
  input: AgentWorkflowRunInput,
  threadId: string,
): Promise<AgentWorkflowRunInput | undefined> {
  const { caller, request } = await requestForCaller(context, threadId, input, { isStored: true });
  if (caller === undefined) return undefined;
  const metadata = metadataWithCaller(request.metadata, caller);
  const goesOnWith = { ...request, ...(metadata === undefined ? {} : { metadata }) };
  return isDeepStrictEqual(goesOnWith, input) ? undefined : goesOnWith;
}

/** Refuses a thread the name of somebody else's session: the thread would show that session. */
export async function assertThreadIdIsFree(
  context: CallerContext,
  threadId: string,
): Promise<void> {
  const caller = studioRunCaller(context);
  if (
    caller === undefined ||
    !(await namesOf(context.state.devStore).isSessionOfOthers(caller, threadId))
  )
    return;
  throw new StudioProtocolError(
    "thread_exists",
    "This thread id is taken; choose another one",
    409,
    { threadId },
  );
}

const SIGNED_IN = Symbol("signed-in caller");

/** Who signed in to start a new run, as a part of its execution context, for its tools; null: nobody. The context's published type does not show it. */
export const signedInBy = (caller: SignedIn | undefined): object => ({
  [SIGNED_IN]: caller ?? null,
});
/** The same from what a waiting run's policy keeps, for the server that takes the run over; nothing for a run that names nobody. */
export function signedInByPolicy(policy: { readonly signedIn?: SignedIn } | undefined): object {
  const caller =
    policy === undefined || !Object.hasOwn(policy, "signedIn") ? undefined : policy.signedIn;
  return caller === undefined ? {} : signedInBy(caller);
}
/** What signedInBy put there; undefined for a run that goes on: it keeps what it was started with. */
export const signedInOf = (context: object): SignedIn | null | undefined =>
  (context as { readonly [SIGNED_IN]?: SignedIn | null })[SIGNED_IN];

/** `metadata` with who signed in to start the run, for its tools, and never with what a request says about that. */
export function metadataWithCaller(
  metadata: JsonObject | undefined,
  caller: SignedIn | null | undefined,
): JsonObject | undefined {
  if (!caller && (metadata === undefined || !Object.hasOwn(metadata, CALLER_METADATA_KEY)))
    return metadata;
  const { [CALLER_METADATA_KEY]: _sent, ...rest } = metadata ?? {};
  return caller ? { ...rest, [CALLER_METADATA_KEY]: { kind: caller.kind, id: caller.id } } : rest;
}
