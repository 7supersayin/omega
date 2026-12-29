/**
 * A model server connected by nothing but its address: `omega login http://127.0.0.1:8317`, and the same behind `omega setup`,
 * `omega connect` and `omega provider add`. Its key is asked for, the server says which models it has and how it is talked to, and only then
 * is anything saved. A proxy such as CLIProxyAPI or LiteLLM, vLLM, a gateway of a company: all are connected so.
 *
 * And what can be done with such a server later by its name: `omega provider check <name> --live` asks it again.
 */
import { pastedApiKey, spaceInKeyReason } from "./auth/pasted-api-key.js";
import { chatConfigHome, persistDefaultUserChatBackend } from "./chat/config.js";
import { savedKeyStore } from "./chat/key-stores.js";
import { modelSaid } from "./chat/model-name.js";
import { bestModel } from "./chat/tui/model-order.js";
import { readAddress, serviceId } from "./chat/tui/own-service.js";
import {
  findServer,
  gaveNoList,
  isKeyRefusal,
  silenceOf,
  statusOf,
} from "./connect/ask-address.js";
import { insideOmega } from "./connect/inside-omega.js";
import { loadModelRegistry } from "./connect/model-registry-overlay.js";
import { wordToCopy } from "./copy-line.js";
import { maskEchoedSpan } from "./environment-variable-name.js";
import {
  askAddedProvider,
  parseHeaders,
  providersRegistryCommand,
  sentHeaders,
  type AddedProviderAnswer,
  type ModelRegistryCommandIo,
} from "./models-registry-command.js";

export interface ConnectAddressIo extends Omit<ModelRegistryCommandIo, "prompt"> {
  readonly prompt?: (
    question: string,
    opts?: { readonly masked?: boolean },
  ) => Promise<string | number>;
}

const USAGE =
  "omega login <address> [--key-stdin | --auth-env NAME | --keyless] [--header Name=Value] [--model <id>] [--id <name>] [--default]";
/** What is passed on to `omega providers add` as it is, each with its value. */
const PASSED_ON = ["--id", "--label", "--header"] as const;

function valuesOf(args: readonly string[], flag: string): readonly string[] {
  return args.flatMap((arg, index) => {
    if (arg.startsWith(`${flag}=`)) return [arg.slice(flag.length + 1)];
    const next = args[index + 1];
    return arg === flag && next !== undefined && !next.startsWith("--") ? [next] : [];
  });
}

/** Every flag, and whether a value follows it. */
const FLAGS: Readonly<Record<string, boolean>> = {
  "--id": true,
  "--label": true,
  "--header": true,
  "--model": true,
  "--default-model": true,
  "--auth-env": true,
  "--key": true,
  "--api-key": true,
  "--key-stdin": false,
  "--keyless": false,
  "--replace": false,
  "--discover": false,
  "--json": false,
  "--default": false,
};

/** The first flag that is none of these, so that a slip in one is not passed over. Its value is never repeated. */
function unknownFlag(args: readonly string[]): string | undefined {
  return args
    .filter((arg) => arg.startsWith("-"))
    .map((arg) => arg.split("=")[0]!)
    .find((flag) => !Object.hasOwn(FLAGS, flag));
}

/** The key that was typed, piped in or named; a number is the exit code of a prompt that was left. */
async function keyFor(
  name: string,
  args: readonly string[],
  io: ConnectAddressIo,
  warn: (line: string) => void,
): Promise<string | number> {
  const env = io.env ?? process.env;
  const [variable] = valuesOf(args, "--auth-env");
  if (variable !== undefined) return env[variable]?.trim() ?? "";
  if (args.includes("--keyless")) return "";
  const [given] = [...valuesOf(args, "--key"), ...valuesOf(args, "--api-key")];
  if (given !== undefined) {
    warn(
      "warning: a key on the command line stays in the history of the shell and other programs can see it. Leave it out to be asked, or use --key-stdin.",
    );
    return given;
  }
  const isAtTerminal = io.isTty ?? (io.readStdin === undefined && process.stdin.isTTY === true);
  if (io.prompt !== undefined || (isAtTerminal && io.readStdin === undefined)) {
    const { readLine, closeInteractivePrompt, PromptInterruptedError } = await import(
      "./auth-command.js"
    );
    try {
      return await (io.prompt ?? readLine)(
        `Key for ${name} (input hidden, press Enter if it needs none): `,
        { masked: true },
      );
    } catch (error) {
      if (!(error instanceof PromptInterruptedError)) throw error;
      return error.signal === "SIGINT" ? 130 : 1;
    } finally {
      if (io.prompt === undefined) closeInteractivePrompt();
    }
  }
  if (!args.includes("--key-stdin")) return "";
  if (io.readStdin !== undefined) return await io.readStdin();
  const { readStdinBounded } = await import("./stdin-input.js");
  return await readStdinBounded(process.stdin);
}

/** `omega login <address>`. Exit code 0: connected; 1: the server did not take it, nothing was saved; 2: the address or a flag is wrong. */
export async function connectAddress(
  address: string,
  args: readonly string[],
  io: ConnectAddressIo = {},
): Promise<number> {
  const env = io.env ?? process.env;
  const out = io.stdout ?? process.stdout;
  const line = (text: string): void => void out.write(`${text}\n`);
  const warn = (text: string): void =>
    void (io.stderr ?? io.stdout ?? process.stderr).write(`${text}\n`);
  const slip = unknownFlag(args);
  if (slip !== undefined) {
    warn(`Unknown option ${maskEchoedSpan(slip)}. Nothing was saved.\n${USAGE}`);
    return 2;
  }
  const read = readAddress(address);
  if (!read.ok) {
    warn(`${read.why} Nothing was saved.`);
    return 2;
  }
  const { host: name } = new URL(read.url);
  const [variable] = valuesOf(args, "--auth-env");
  const passedOn = PASSED_ON.flatMap((flag) =>
    valuesOf(args, flag).flatMap((value) => [flag, value]),
  );
  const { prompt: _, ...command } = io;
  const add = (more: readonly string[], key?: string): Promise<number> =>
    providersRegistryCommand(["add", ...passedOn, ...more], {
      ...command,
      ...(key !== undefined ? { readStdin: async () => key } : {}),
      stdout: { write: () => true },
    });
  // A model may have written this. Whether it may name a variable, and where its value goes, is decided there, before anything is sent.
  if (
    insideOmega(io) &&
    (variable !== undefined || valuesOf(args, "--header").some((value) => value.includes("=env:")))
  )
    return await add([
      "--openai-compatible",
      read.url,
      ...(variable !== undefined ? ["--auth-env", variable] : ["--keyless"]),
    ]);
  let headers: Record<string, string>;
  try {
    headers = sentHeaders(parseHeaders(args), env);
  } catch (error) {
    warn(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  if (variable !== undefined && !env[variable]?.trim()) {
    warn(`$${wordToCopy(variable, "NAME")} is not set in this shell. Nothing was saved.`);
    return 1;
  }
  const typed = await keyFor(name, args, io, warn);
  if (typeof typed === "number") {
    warn("Stopped. Nothing was saved.");
    return typed;
  }
  const key = pastedApiKey(typed);
  const noKey = key === "" ? undefined : spaceInKeyReason(key);
  if (noKey !== undefined) {
    warn(`${noKey} Nothing was saved.`);
    return 1;
  }
  const known = serviceId(read.url, { env, ...(io.cwd !== undefined ? { cwd: io.cwd } : {}) });
  const found = await findServer(
    { id: valuesOf(args, "--id")[0] ?? known.id, baseUrl: read.url, key, headers },
    { env, ...(io.fetch !== undefined ? { fetch: io.fetch } : {}) },
  );
  const [model] = [...valuesOf(args, "--model"), ...valuesOf(args, "--default-model")];
  const { answer, baseUrl } = found;
  if (!answer.ok && found.hasNoList === undefined) {
    warn(`${whyNot(name, key, answer)} Nothing was saved.`);
    return 1;
  }
  if (found.hasNoList !== undefined && model === undefined) {
    warn(
      `${name} answers, but does not say which models it has. Name one with --model <id>. Nothing was saved.`,
    );
    return 1;
  }
  const kind = found.hasNoList?.kind ?? (answer.ok ? answer.kind : "openai-compatible");
  const ids = answer.ok
    ? answer.models.filter(({ hidden }) => hidden !== true).map(({ id }) => id)
    : [];
  const first = model ?? bestModel(ids)!;
  const place = serviceId(baseUrl, { env, ...(io.cwd !== undefined ? { cwd: io.cwd } : {}) });
  const id = valuesOf(args, "--id")[0] ?? place.id;
  const code = await add(
    [
      kind === "anthropic" ? "--anthropic-compatible" : "--openai-compatible",
      baseUrl,
      ...(valuesOf(args, "--id").length === 0 ? ["--id", id] : []),
      ...(valuesOf(args, "--label").length === 0 ? ["--label", place.label ?? name] : []),
      ...(variable !== undefined
        ? ["--auth-env", variable]
        : key === ""
          ? ["--keyless"]
          : ["--key-stdin"]),
      "--default-model",
      first,
      ...(place.replaces || args.includes("--replace") ? ["--replace"] : []),
      ...(ids.length > 0 ? ["--discover"] : []),
    ],
    key,
  );
  if (code !== 0) return code;
  if (ids.length === 0) {
    const { modelsRegistryCommand } = await import("./models-registry-command.js");
    await modelsRegistryCommand(["add", first, "--provider", id], {
      ...command,
      stdout: { write: () => true },
    });
  }
  // What new chats run on is for the person to choose, not for a model that wrote this command.
  const home = chatConfigHome(savedKeyStore(env).dir, env);
  const isDefault =
    !insideOmega(io) && persistDefaultUserChatBackend(home, id, first, { onlyIfUnset: !args.includes("--default") });
  if (args.includes("--json")) {
    line(JSON.stringify({ connected: { id, address: baseUrl, kind, models: ids, model: first } }));
    return 0;
  }
  const count = ids.length === 0 ? "" : `, ${ids.length} ${ids.length === 1 ? "model" : "models"}`;
  line(`✓ Connected ${name}${count}. ${modelSaid(first)} answers, /model changes it.`);
  line(
    `  Next: ${isDefault ? "omega" : `omega chat --backend ${wordToCopy(id, "NAME")}`} · test it: omega provider check ${wordToCopy(id, "NAME")} --live`,
  );
  return 0;
}

/** Why a server was not taken, in one sentence. */
export function whyNot(
  name: string,
  key: string,
  answer: {
    readonly error: string;
    readonly status?: number;
    readonly refused?: true;
    readonly isUnreachable?: true;
  },
): string {
  if (answer.refused === true) return `${answer.error.replace(/\.$/u, "")}.`;
  if (answer.isUnreachable === true)
    return `${silenceOf(name, answer)}. Is it running, and is the address right?`;
  const status = statusOf(answer);
  if (status === 401)
    return key === ""
      ? `${name} wants a key. In a chat: /login and its address. In a script, pipe it in with --key-stdin.`
      : `${name} did not accept this key.`;
  if (status === 403)
    return `${name} refused the request (403). It may want another key, or a header of its own: --header Name=Value.`;
  if (status !== undefined) return `${name} has a problem now (HTTP ${status}).`;
  return `${name}: ${answer.error}.`;
}

/** The server that `omega provider check|test|rotate <name>` means, if it is one that was added; `<name>/<model>` counts too. */
export function addedProviderNamed(
  word: string | undefined,
  io: Pick<ModelRegistryCommandIo, "env" | "cwd">,
): { readonly id: string; readonly account?: string } | undefined {
  if (word === undefined) return undefined;
  const { providers } = loadModelRegistry({
    env: io.env ?? process.env,
    ...(io.cwd !== undefined ? { projectRoot: io.cwd } : {}),
  });
  const wanted = word.toLowerCase();
  const found = providers.find(({ id }) => wanted === id || wanted.startsWith(`${id}/`));
  if (found === undefined) return undefined;
  const { auth } = found;
  return {
    id: found.id,
    ...(auth !== undefined && "credential" in auth ? { account: auth.credential } : {}),
  };
}

/** What an added server says now, for a person: whether it can be used, and in which words. */
export function saidOfAdded(
  name: string,
  answer: AddedProviderAnswer,
): {
  readonly state: "works" | "answers" | "refused" | "silent" | "unusable";
  readonly words: string;
} {
  if (answer.ok) {
    const count = answer.models.length;
    return {
      state: "works",
      words: `${name} answers and has ${count} ${count === 1 ? "model" : "models"}`,
    };
  }
  if ("notAsked" in answer)
    return { state: "unusable", words: `${name} was not asked: ${answer.notAsked}` };
  if (answer.refused === true) return { state: "unusable", words: answer.error };
  if (answer.isUnreachable === true) return { state: "silent", words: silenceOf(name, answer) };
  const status = statusOf(answer);
  if (isKeyRefusal(status))
    return { state: "refused", words: `${name} does not accept the key (HTTP ${status})` };
  return gaveNoList(answer)
    ? {
        state: "answers",
        words: `${name} answers, but does not say which models it has, so the key was not tested`,
      }
    : { state: "silent", words: `${name} has a problem now: ${answer.error}` };
}

/** `omega provider check <name> [--live]` and `omega provider test <name>` for a server that was added. */
export async function checkAdded(
  id: string,
  isLive: boolean,
  io: ModelRegistryCommandIo,
): Promise<number> {
  const env = io.env ?? process.env;
  const provider = loadModelRegistry({
    env,
    ...(io.cwd !== undefined ? { projectRoot: io.cwd } : {}),
  }).providers.find((entry) => entry.id === id)!;
  const line = (text: string): void => void (io.stdout ?? process.stdout).write(`${text}\n`);
  const name = new URL(provider.baseUrl).host;
  if (!isLive) {
    line(`${id}  ${name}  (not asked; add --live to ask it)`);
    return 0;
  }
  const { state, words } = saidOfAdded(name, await askAddedProvider(id, { ...io, testsKey: true }));
  line(
    `${state === "works" ? "active" : state === "answers" ? "not checked" : state}  ${id}  ${words}.`,
  );
  if (state === "refused")
    line(`Give it another key: omega provider rotate ${wordToCopy(id, "NAME")}`);
  if (state === "silent") line("Start it, or check its address with: omega provider list");
  return state === "works" ? 0 : 1; // one that was not tested is not called good, as with a company's key
}

import { readKeyFile, type ProxyTool, type ToolProxy } from "./connect/proxy-discover.js";
import type { NotRead } from "./connect/bounded-file.js";
import { reusableProxy } from "./connect/reuse-sync.js";
import { shownAddress } from "./connect/service-address.js";

const TOOL_NAME: Readonly<Record<ProxyTool, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
};
const KEY_FLAGS = ["--key-stdin", "--auth-env", "--key", "--api-key", "--keyless"] as const;

/**
 * `omega login --from-claude`, `omega login --from-codex`, and `omega login anthropic|openai --reuse` where that tool goes through a proxy: the
 * same as `omega login <address>` with the address and the key that the tool has. Undefined when the tool names no proxy, so that the
 * caller can take over its sign-in. The other codes are those of {@link connectAddress}.
 */
export async function connectToolProxy(
  tool: ProxyTool,
  args: readonly string[],
  io: ConnectAddressIo = {},
): Promise<number | undefined> {
  const env = io.env ?? process.env;
  const warn = (text: string): void =>
    void (io.stderr ?? io.stdout ?? process.stderr).write(`${text}\n`);
  const { proxy, unusable } = reusableProxy(tool, env);
  if (unusable?.isNotRead === true)
    warn(`Omega does not read the settings of ${TOOL_NAME[tool]}: ${unusable.why} (${unusable.file}).`);
  else if (unusable !== undefined) {
    warn(`${TOOL_NAME[tool]} goes through a proxy, but ${unusable.why} (${unusable.file}). Nothing was saved.`);
    return 1;
  }
  if (proxy === undefined) return undefined;
  // The key would leave the file of another program. That is for the person to say, not for a model that wrote this command.
  if (insideOmega(io)) {
    warn(`Only you can take over the proxy of ${TOOL_NAME[tool]}: run this command in a terminal of your own. Nothing was saved.`);
    return 1;
  }
  if (!args.includes("--json"))
    warn(`${TOOL_NAME[tool]} goes through a proxy at ${proxy.host} (${proxy.file}). Connecting it to Omega.`);
  if (KEY_FLAGS.some((flag) => args.some((arg) => arg === flag || arg.startsWith(`${flag}=`))))
    return await connectAddress(proxy.baseUrl, args, io);
  if (proxy.keyVariable !== undefined)
    return await connectAddress(proxy.baseUrl, ["--auth-env", proxy.keyVariable, ...args], io);
  const inFile = proxy.keyFile === undefined ? undefined : readKeyFile(proxy.keyFile, env);
  const key = proxy.key ?? (inFile !== undefined && "key" in inFile ? inFile.key : undefined);
  if (key !== undefined) {
    const { prompt: _, ...rest } = io;
    // Never an argument: those are seen by other programs, and stay in histories.
    return await connectAddress(proxy.baseUrl, ["--key-stdin", ...args], {
      ...rest,
      readStdin: async () => key.reveal(),
    });
  }
  const why = keyNotRead(tool, proxy, inFile !== undefined && "why" in inFile ? inFile.why : undefined);
  if (why !== undefined) {
    const canAsk = io.prompt !== undefined || (io.isTty ?? process.stdin.isTTY === true);
    warn(canAsk ? why : `${why} Pipe the key into: omega login ${wordToCopy(shownAddress(proxy.baseUrl), "ADDRESS")} --key-stdin`);
    if (!canAsk) return 1;
  }
  return await connectAddress(proxy.baseUrl, args, io);
}

function keyNotRead(tool: ProxyTool, { keyFile, keyProgram }: ToolProxy, fileWhy?: NotRead): string | undefined {
  if (fileWhy === "outside")
    return `${TOOL_NAME[tool]} has its key from a file outside your home folder, which Omega does not open: ${keyFile}.`;
  if (fileWhy === "others")
    return `${TOOL_NAME[tool]} has its key from a file that others on this computer can change, so Omega does not use it: ${keyFile}.`;
  if (keyFile !== undefined) return `The file that ${TOOL_NAME[tool]} has its key from holds no key: ${keyFile}.`;
  if (keyProgram !== undefined)
    return `${TOOL_NAME[tool]} gets its key from a program (${keyProgram}), which Omega does not start by itself.`;
  return undefined;
}
