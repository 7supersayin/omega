/** How each connected server is at this moment, in the few words that the list of `/mcp` needs. */
import { ownField } from "../own-fields.js";
import { type ChatMcpBridgeDiagnostic, NOT_STARTED } from "./mcp-bridge.js";

export type ServerState = "works" | "connecting" | "sign-in" | "key" | "broken" | "off";

export interface ServerNow {
  readonly name: string;
  readonly state: ServerState;
  /** How many of its tools Omega can use. */
  readonly tools: number;
  /** On the web, and not a program on this computer. */
  readonly isRemote: boolean;
  /** Why it does not work: a sentence. */
  readonly why?: string;
  /** What it wrote itself before it failed. Secrets were masked where it was read. */
  readonly said?: string;
  /** The variable that has to hold its key. */
  readonly key?: string;
  /** How many of its tools changed and wait until somebody allows them. */
  readonly heldBack?: number;
  /** It came with this plugin, which turns it on and off. */
  readonly plugin?: string;
}

export interface ServersNowInput {
  readonly configured: readonly {
    readonly name: string;
    readonly command?: string;
    readonly url?: string;
    readonly enabled?: boolean;
    readonly pluginId?: string;
  }[];
  readonly diagnostics: readonly ChatMcpBridgeDiagnostic[];
  readonly isLoaded: (name: string) => boolean;
  readonly isConnecting: (name: string) => boolean;
  readonly toolCount: (name: string) => number;
}

/** `Error: ` at the begin says nothing that the list does not say. */
const saidIn = (note: string): string | undefined =>
  /^\s*server said: (?:Error: )?(.+)$/mu.exec(note)?.[1];

/** Omega did not start it on purpose, and its note says why and names the command that allows it. */
export const wasNotStarted = ({ error }: { readonly error?: string | undefined }): boolean =>
  error?.startsWith(NOT_STARTED) === true;

function whyNot(
  { failure, note, error }: ChatMcpBridgeDiagnostic,
  server: { readonly command?: string; readonly url?: string },
): string {
  const command = ownField(server, "command");
  const url = ownField(server, "url");
  const headline = (note.split("\n")[0] ?? "").replace(/^\s*[⚠·]?\s*(?:MCP\s+)?/u, "");
  if (failure === undefined || wasNotStarted({ error })) return headline;
  if (error === "circuit breaker open")
    return "It failed too often, so Omega leaves it alone for a while. “Try again” asks it at once.";
  if (failure === "spawn-missing")
    return `The program “${command ?? "?"}” is not on this computer.`;
  if (failure === "timeout") return "It did not answer in time.";
  if (failure === "not-mcp") return "Something else answers at its address. Is the address right?";
  if (failure === "local-setup") return "It has to be set up on this computer first.";
  if (failure === "reserved-name" || failure === "credential-store") return headline;
  return url === undefined
    ? "It stops as soon as it is started."
    : "It does not answer at its address.";
}

export function serversNow(input: ServersNowInput): readonly ServerNow[] {
  const lower = (name: string): string => name.toLowerCase();
  const found = new Map(input.diagnostics.map((one) => [lower(one.name), one]));
  return input.configured.map((server): ServerNow => {
    const { name } = server;
    const url = ownField(server, "url");
    const one = found.get(lower(name));
    const heldBack = one?.surfaceWithheldToolNames?.length ?? 0;
    const base = {
      name,
      tools: 0,
      isRemote: url !== undefined,
      ...(heldBack > 0 ? { heldBack } : {}),
      ...(server.pluginId === undefined ? {} : { plugin: server.pluginId }),
    };
    if (server.enabled === false) return { ...base, state: "off" };
    if (input.isLoaded(name)) return { ...base, state: "works", tools: input.toolCount(name) };
    if (input.isConnecting(name) || one?.connecting === true)
      return { ...base, state: "connecting" };
    if (one === undefined)
      return { ...base, state: "broken", why: "It is new here and not loaded yet." };
    if (one.failure === "needs-oauth") return { ...base, state: "sign-in" };
    if (one.failure === "needs-key") {
      const key = /\/mcp key ([A-Za-z_]\w*)/u.exec(one.note)?.[1];
      return { ...base, state: "key", ...(key === undefined ? {} : { key }) };
    }
    const said = saidIn(one.note);
    return {
      ...base,
      state: "broken",
      why: whyNot(one, { ...server, ...(url === undefined ? {} : { url }) }),
      ...(said === undefined ? {} : { said }),
    };
  });
}

/** The answer when a server was asked again and still does not work; undefined when it is not known why. */
export const brokenServerLine = (server: ServerNow | undefined): string | undefined =>
  server?.why === undefined
    ? undefined
    : `${server.name} still does not work. ${server.why}${server.said === undefined ? "" : ` It says: ${server.said}`}`;

const NAMED = 4;

const listed = (words: readonly string[]): string =>
  words.length > NAMED
    ? `${words.slice(0, NAMED).join(", ")} and ${words.length - NAMED} more`
    : words.join(", ");

/** What the chat says of the connected tools when it begins, or when one of them answers later: at most two lines. */
export function serversLine(servers: readonly ServerNow[]): string | undefined {
  const working = servers
    .filter(({ state }) => state === "works")
    .map(({ name, tools }) => `${name} (${tools} tool${tools === 1 ? "" : "s"})`);
  const waiting = servers.flatMap(({ name, state, heldBack = 0 }) => {
    if (state === "sign-in") return [`${name} wants you to sign in`];
    if (state === "key") return [`${name} needs its key`];
    if (state === "broken") return [`${name} does not work`];
    if (state === "connecting") return [`${name} is still starting`];
    return heldBack === 0 ? [] : [`${name} has changed tools that wait for your yes`];
  });
  const lines = [
    ...(working.length === 0 ? [] : [`Connected: ${listed(working)}`]),
    ...(waiting.length === 0 ? [] : [`${listed(waiting)}. /mcp shows what to do.`]),
  ];
  return lines.length === 0 ? undefined : lines.join("\n");
}
