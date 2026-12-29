/**
 * The proxy that another tool of the person already uses. Claude Code names one in `~/.claude/settings.json` (`env.ANTHROPIC_BASE_URL` with a
 * token or a key beside it), Codex in `~/.codex/config.toml` (`model_provider` and its `[model_providers.<id>]`).
 *
 * Both files are only read. No program that they name is ever started: a key that comes from a program is reported by the program's name.
 * A key is held as a {@link RedactedSecret}, so that nothing prints it by accident. Only the files in the person's home count, never those of
 * a project folder, which somebody else may have written.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ownField, regExpTest } from "../own-fields.js";
import { baseUrlCharacterProblem, baseUrlProblem } from "./model-registry-overlay.js";
import { RedactedSecret } from "./redacted-secret.js";

export type ProxyTool = "claude-code" | "codex";

/** What Claude Code signs in with, by the name of its variable. */
export const CLAUDE_CREDENTIALS = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;
export type ClaudeCredentials = Partial<
  Record<(typeof CLAUDE_CREDENTIALS)[number], RedactedSecret>
>;

export interface ToolProxy {
  readonly tool: ProxyTool;
  /** The file that names it. */
  readonly file: string;
  /** As it stands there, without a slash at its end. */
  readonly baseUrl: string;
  /** `127.0.0.1:8317`: how a person is told of it. */
  readonly host: string;
  readonly key?: RedactedSecret;
  /** All that Claude Code sends there, when `tool` is Claude Code. */
  readonly credentials?: ClaudeCredentials;
  /** The key is in this variable. */
  readonly keyVariable?: string;
  /** The key is the text of this file. It is not read here: see {@link readKeyFile}. */
  readonly keyFile?: string;
  /** The key comes from this program, which is not started. Its arguments are left out: one can be a key. */
  readonly keyProgram?: string;
  /** The model that the tool itself is set to. */
  readonly model?: string;
  /** The models that the tool offers for it. */
  readonly models: readonly string[];
}

export interface FoundToolProxies {
  readonly proxies: readonly ToolProxy[];
  /** An address that is named, but cannot be used, and why. */
  readonly unusable: readonly {
    readonly tool: ProxyTool;
    readonly file: string;
    readonly why: string;
  }[];
}

type Values = Readonly<Record<string, string | undefined>>;

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_KEY_FILE_BYTES = 4096;
const MAX_MODELS = 500;
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127}$/u;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
/** What an HTTP header can carry, without a space. */
const SENDABLE = /^[\x21-\x7e]{1,4096}$/u;

/**
 * The proxies of the tools on this computer. `homeDir` stands for the whole home: with it, variables that name another folder do not count.
 * Without a home in `env` nothing is read.
 */
export function discoverLocalToolProxies(env: Values, homeDir?: string): FoundToolProxies {
  const found = [claudeCodeSettings(env, homeDir), codexSettings(env, homeDir)].filter(
    (one) => one !== undefined,
  );
  return {
    proxies: found.flatMap((one) => ("why" in one ? [] : [one])),
    unusable: found.flatMap((one) => ("why" in one ? [one] : [])),
  };
}

type Unusable = FoundToolProxies["unusable"][number];

function folderOf(
  env: Values,
  homeDir: string | undefined,
  variable: string,
  name: string,
): string | undefined {
  const named = homeDir === undefined ? env[variable]?.trim() : undefined;
  if (named) return named;
  const home = homeDir ?? (env["HOME"]?.trim() || env["USERPROFILE"]?.trim());
  return home ? path.join(home, name) : undefined;
}

/** The text of a plain file that is not too long; undefined for anything else, such as a pipe, which would hold up the caller. */
function textOf(file: string, most: number): string | undefined {
  try {
    const found = statSync(file, { throwIfNoEntry: false });
    if (found === undefined || !found.isFile() || found.size > most) return undefined;
    return readFileSync(file, "utf8").replace(/^\uFEFF/u, "");
  } catch {
    return undefined;
  }
}

const textIn = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const isVendorHost = (hostname: string): boolean =>
  regExpTest(/^(?:api\.anthropic\.com|(?:[a-z]+\.)?api\.openai\.com|chatgpt\.com)\.?$/iu, hostname);

/** The address of a proxy, or why it is none that a key may be sent to. Undefined for the company's own. */
function proxyAddress(
  raw: string,
): { readonly baseUrl: string; readonly host: string } | { readonly why: string } | undefined {
  const why = baseUrlCharacterProblem(raw) ?? baseUrlProblem(raw);
  if (why !== undefined) return { why: `its address ${why}` };
  const { hostname, host, search, hash } = new URL(raw);
  if (isVendorHost(hostname)) return undefined;
  if (search !== "" || hash !== "") return { why: "its address has a ? or a #" };
  return { baseUrl: raw.replace(/\/+$/u, ""), host };
}

function credentialsIn(values: unknown): ClaudeCredentials {
  const found: ClaudeCredentials = {};
  for (const name of CLAUDE_CREDENTIALS) {
    const value = textIn(ownField(values, name));
    if (value !== undefined && regExpTest(SENDABLE, value))
      found[name] = new RedactedSecret(value, "tool-proxy-key");
  }
  return found;
}

function claudeCodeSettings(
  env: Values,
  homeDir: string | undefined,
): ToolProxy | Unusable | undefined {
  const folder = folderOf(env, homeDir, "CLAUDE_CONFIG_DIR", ".claude");
  if (folder === undefined) return undefined;
  const file = path.join(folder, "settings.json");
  const settings = jsonObject(textOf(file, MAX_FILE_BYTES));
  const values = ownObject(settings, "env");
  const raw = values === undefined ? undefined : textIn(ownField(values, "ANTHROPIC_BASE_URL"));
  if (settings === undefined || raw === undefined) return undefined;
  const address = proxyAddress(raw);
  if (address === undefined) return undefined;
  if ("why" in address) return { tool: "claude-code", file, why: address.why };
  const credentials = credentialsIn(values);
  const key = credentials.ANTHROPIC_AUTH_TOKEN ?? credentials.ANTHROPIC_API_KEY;
  const options = ownField(ownObject(settings, "modelPicker") ?? {}, "options");
  const models = (Array.isArray(options) ? options.slice(0, MAX_MODELS) : []).flatMap((option) => {
    const name = textIn(isObject(option) ? ownField(option, "model") : option);
    return name !== undefined && regExpTest(MODEL_NAME, name) ? [name] : [];
  });
  const model = textIn(ownField(settings, "model"));
  return {
    tool: "claude-code",
    file,
    ...address,
    ...(key !== undefined ? { key } : {}),
    credentials,
    ...(model !== undefined && regExpTest(MODEL_NAME, model) ? { model } : {}),
    models: [...new Set(models)],
  };
}

export interface ClaudeCodeProxy extends Pick<ToolProxy, "baseUrl" | "host" | "model" | "models"> {
  readonly credentials: ClaudeCredentials;
  /** Where it is named: a file, or `the environment`. */
  readonly place: string;
  readonly isFromEnvironment: boolean;
}

/**
 * The proxy that Claude Code uses when it is started from `env`, with what it signs in with there: the one in its settings, which go before
 * the environment in Claude Code too, else the one in the environment. An address and a key are only taken from the same place. Undefined
 * without both, and for Anthropic's own address: there the person's sign-in counts.
 */
export function claudeCodeProxyIn(env: Values): ClaudeCodeProxy | undefined {
  const saved = claudeCodeSettings(env, undefined);
  if (saved !== undefined && "baseUrl" in saved && saved.key !== undefined) {
    const { file, baseUrl, host, model, models, credentials = {} } = saved;
    return {
      baseUrl,
      host,
      ...(model !== undefined ? { model } : {}),
      models,
      credentials,
      place: file,
      isFromEnvironment: false,
    };
  }
  const raw = textIn(ownField(env, "ANTHROPIC_BASE_URL"));
  const address = raw === undefined ? undefined : proxyAddress(raw);
  const credentials = credentialsIn(env);
  if (address === undefined || "why" in address || Object.keys(credentials).length === 0)
    return undefined;
  return {
    ...address,
    models: [],
    credentials,
    place: "the environment",
    isFromEnvironment: true,
  };
}

function codexSettings(env: Values, homeDir: string | undefined): ToolProxy | Unusable | undefined {
  const folder = folderOf(env, homeDir, "CODEX_HOME", ".codex");
  if (folder === undefined) return undefined;
  const file = path.join(folder, "config.toml");
  const text = textOf(file, MAX_FILE_BYTES);
  const config = text === undefined ? undefined : readToml(text);
  if (config === undefined) return undefined;
  const profile = tableIn(tableIn(config, "profiles"), textIn(config.get("profile")));
  const id = textIn(profile?.get("model_provider")) ?? textIn(config.get("model_provider"));
  const provider = tableIn(tableIn(config, "model_providers"), id);
  const raw = textIn(provider?.get("base_url"));
  if (provider === undefined || raw === undefined) return undefined;
  const address = proxyAddress(raw);
  if (address === undefined) return undefined;
  if ("why" in address) return { tool: "codex", file, why: address.why };
  const model = textIn(profile?.get("model")) ?? textIn(config.get("model"));
  const isName = model !== undefined && regExpTest(MODEL_NAME, model);
  return {
    tool: "codex",
    file,
    ...address,
    ...codexKey(provider),
    ...(isName ? { model } : {}),
    models: isName ? [model] : [],
  };
}

/** Where Codex has the key from: a variable, the file itself, or a program. */
function codexKey(
  provider: TomlTable,
): Pick<ToolProxy, "key" | "keyVariable" | "keyFile" | "keyProgram"> {
  const variable = textIn(provider.get("env_key"));
  if (variable !== undefined && regExpTest(VARIABLE_NAME, variable))
    return { keyVariable: variable };
  const written = textIn(provider.get("experimental_bearer_token"));
  if (written !== undefined && regExpTest(SENDABLE, written))
    return { key: new RedactedSecret(written, "tool-proxy-key") };
  const auth = tableIn(provider, "auth");
  const program = textIn(auth?.get("command"));
  if (program === undefined) return {};
  const args = auth?.get("args");
  const [only, ...more] = Array.isArray(args) ? (args as readonly TomlValue[]) : [];
  // `cat <file>` says where the key is. The file can be read without starting anything.
  if (
    regExpTest(/^(?:(?:\/usr)?\/bin\/)?cat$/u, program) &&
    typeof only === "string" &&
    more.length === 0 &&
    path.isAbsolute(only)
  )
    return { keyFile: only };
  const name = path.basename(program);
  return { keyProgram: regExpTest(/^[\w.+-]{1,64}$/u, name) ? name : "a program" };
}

/** The key in a {@link ToolProxy.keyFile}: a short file with one word in it. Any other file is not taken for a key. */
export function readKeyFile(file: string): RedactedSecret | undefined {
  const text = textOf(file, MAX_KEY_FILE_BYTES)?.trim();
  return text !== undefined && regExpTest(SENDABLE, text)
    ? new RedactedSecret(text, "tool-proxy-key")
    : undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function jsonObject(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function ownObject(
  value: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown> | undefined {
  const inner = value === undefined ? undefined : ownField(value, key);
  return isObject(inner) ? inner : undefined;
}

/** A number or a date is `null`: nothing here needs one. */
type TomlValue = string | boolean | null | readonly TomlValue[] | TomlTable;
interface TomlTable extends Map<string, TomlValue> {}

function tableIn(table: TomlTable | undefined, key: string | undefined): TomlTable | undefined {
  const inner = key === undefined ? undefined : table?.get(key);
  return inner instanceof Map ? inner : undefined;
}

const TOML_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["b", "\b"],
  ["t", "\t"],
  ["n", "\n"],
  ["f", "\f"],
  ["r", "\r"],
  ["e", "\u001b"],
  ['"', '"'],
  ["\\", "\\"],
]);

/** The tables and texts of a TOML file. Undefined where any part of it is not understood: a guess could name the wrong address. */
function readToml(text: string): TomlTable | undefined {
  let at = 0;
  const wrong = (): never => {
    throw new SyntaxError("not TOML");
  };
  const take = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0];
    if (found !== undefined) at += found.length;
    return found;
  };
  const skipSpace = (): void => void take(/[ \t]*/uy);
  const skipLines = (): void => {
    while (take(/[ \t\r\n]+|#[^\n]*/uy) !== undefined);
  };
  const endLine = (): void => {
    take(/[ \t]*(?:#[^\r\n]*)?/uy);
    if (at < text.length && take(/\r?\n/uy) === undefined) wrong();
  };

  const quoted = (): string => {
    const mark = take(/"""|'''|"|'/uy) ?? wrong();
    const isLong = mark.length === 3;
    if (isLong) take(/\r?\n/uy);
    let value = "";
    for (;;) {
      if (at >= text.length) wrong();
      if (text.startsWith(mark, at)) {
        at += mark.length;
        // Up to two more quotes belong to the text of a long one.
        if (isLong) value += take(mark === '"""' ? /"{0,2}/uy : /'{0,2}/uy) ?? "";
        return value;
      }
      const sign = text[at]!;
      at += 1;
      if (sign === "\n" && !isLong) wrong();
      if (sign !== "\\" || mark.startsWith("'")) {
        value += sign;
        continue;
      }
      if (isLong && take(/[ \t]*\r?\n[ \t\r\n]*/uy) !== undefined) continue;
      const code = take(/u[\dA-Fa-f]{4}|U[\dA-Fa-f]{8}|x[\dA-Fa-f]{2}/uy);
      if (code !== undefined) {
        const point = Number.parseInt(code.slice(1), 16);
        value += point > 0x10ffff ? wrong() : String.fromCodePoint(point);
        continue;
      }
      value += TOML_ESCAPES.get(text[at] ?? "") ?? wrong();
      at += 1;
    }
  };

  const keys = (): string[] => {
    const names: string[] = [];
    do {
      skipSpace();
      names.push(take(/[A-Za-z0-9_-]+/uy) ?? quoted());
      skipSpace();
    } while (take(/\./uy) !== undefined);
    return names;
  };

  /** The table below `table` that `names` lead to. In a list of tables the last one is meant. */
  const inner = (table: TomlTable, names: readonly string[]): TomlTable =>
    names.reduce<TomlTable>((from, name) => {
      const there = from.get(name);
      const last = Array.isArray(there) ? (there as readonly TomlValue[]).at(-1) : there;
      if (last instanceof Map) return last;
      if (there !== undefined) wrong();
      const made: TomlTable = new Map();
      from.set(name, made);
      return made;
    }, table);

  const assign = (table: TomlTable, depth: number): void => {
    const names = keys();
    if (take(/=/uy) === undefined) wrong();
    skipSpace();
    const target = inner(table, names.slice(0, -1));
    const name = names.at(-1)!;
    if (target.has(name)) wrong();
    target.set(name, value(depth));
  };

  const value = (depth: number): TomlValue => {
    if (depth > 32) wrong();
    if (text[at] === '"' || text[at] === "'") return quoted();
    if (take(/\[/uy) !== undefined) {
      const list: TomlValue[] = [];
      for (;;) {
        skipLines();
        if (take(/\]/uy) !== undefined) return list;
        list.push(value(depth + 1));
        skipLines();
        if (take(/,/uy) === undefined && text[at] !== "]") wrong();
      }
    }
    if (take(/\{/uy) !== undefined) {
      const table: TomlTable = new Map();
      for (;;) {
        skipLines();
        if (take(/\}/uy) !== undefined) return table;
        assign(table, depth + 1);
        skipLines();
        if (take(/,/uy) === undefined && text[at] !== "}") wrong();
      }
    }
    const bare = take(/\d{4}-\d\d-\d\d \d[\w+.:-]*|[\w+.:-]+/uy) ?? wrong();
    return bare === "true" ? true : bare === "false" ? false : null;
  };

  try {
    const root: TomlTable = new Map();
    let table = root;
    for (;;) {
      skipLines();
      if (at >= text.length) return root;
      if (take(/\[\[/uy) !== undefined) {
        const names = keys();
        if (take(/\]\]/uy) === undefined) wrong();
        const above = inner(root, names.slice(0, -1));
        const list = above.get(names.at(-1)!) ?? [];
        if (!Array.isArray(list)) wrong();
        table = new Map();
        above.set(names.at(-1)!, [...(list as readonly TomlValue[]), table]);
      } else if (take(/\[/uy) !== undefined) {
        const names = keys();
        if (take(/\]/uy) === undefined) wrong();
        table = inner(root, names);
      } else assign(table, 0);
      endLine();
    }
  } catch {
    return undefined;
  }
}

/** The way out of a sign-in that is refused or used up: the proxy that the person has beside it. */
export interface ProxyWayOut {
  readonly host: string;
  readonly tool?: ProxyTool;
  /** What `omega login` takes. Left out when the path of the address may say more than a person wants on the screen. */
  readonly address?: string;
  /** It is connected already: `<provider>/<model>`. */
  readonly connected?: string;
}

/** By the id of the model provider that sends a saved sign-in, as its failures name it. */
const waysOut = new Map<string, () => ProxyWayOut | undefined>();

/** Says how to find the way out for `providerId`. Without `find`, as for a key, there is none. The files are only read when a message fails. */
export function noteSignInRoute(providerId: string, find?: () => ProxyWayOut | undefined): void {
  if (find === undefined) waysOut.delete(providerId);
  else waysOut.set(providerId, find);
}

/** The way out for a failure in the words of a model provider: `Model provider <id> failed: ...`, also with the name of the error before it. */
export function proxyWayOutOf(failure: string): ProxyWayOut | undefined {
  const [, id = ""] = /^(?:[\w$]{1,60}: )?Model provider (\S{1,200}) failed:/u.exec(failure) ?? [];
  try {
    return waysOut.get(id)?.();
  } catch {
    return undefined; // a hint never replaces the failure that it is about
  }
}
