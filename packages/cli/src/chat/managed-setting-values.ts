/**
 * Reads the values of a managed settings file before the parser (managed-settings.ts) does. A value in another form that
 * is clearly meant is taken as meant: one text for a list, `"true"` for `true`, `Required` for `required`. Any other value
 * that Omega does not know counts as the strictest one of its setting, and is named. It would be dropped otherwise, and
 * the company would believe that its rule holds.
 */
import { maskEchoedSpan } from "../environment-variable-name.js";
import { ownField, regExpTest } from "../own-fields.js";

type Fields = Record<string, unknown>;

export interface ReadValues {
  /** A copy of the file's object with the values that count. */
  readonly values: Fields;
  /** One text for each value that Omega does not know: the setting, the value, what counts, and the right words. */
  readonly findings: readonly string[];
}

const isFields = (value: unknown): value is Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A place that was left open, as managed-settings-check.ts reads it. */
const isLeftOpen = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");

/** A value as a finding quotes it: short, and nothing of what an object holds. */
function shown(value: unknown): string {
  if (typeof value === "object" && value !== null)
    return Array.isArray(value) ? "a list" : "an object";
  const text =
    JSON.stringify(typeof value === "string" ? maskEchoedSpan(value) : value) ?? "nothing";
  const short = text.length > 60 ? `${text.slice(0, 60)}..."` : text;
  return short.split("").map(printable).join("");
}

/** A character as it is, or as `\\u00e4` when a terminal could read it as something else than text. */
const printable = (char: string): string =>
  char >= " " && char <= "~" ? char : `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** What counts for a value of one setting. `name` is the setting with its section, as in `tools.deny`, and `beside` that section. */
type Read = (value: unknown, name: string, findings: string[], beside: Fields) => unknown;

const unknown = (name: string, value: unknown, counts: string, write: string): string =>
  `${name} is ${shown(value)}, which Omega does not know, so ${counts} counts, the strictest value. Write ${write}.`;

const ON = ["true", "yes", "on", "1"];
const OFF = ["false", "no", "off", "0"];
/** A word in small letters, also for `true`, `0` and a list that holds only one value. */
function wordOf(value: unknown): string {
  const one: unknown = Array.isArray(value) && value.length === 1 ? value[0] : value;
  return typeof one === "object" ? "" : String(one).trim().toLowerCase();
}

const onOff =
  (strictest: boolean): Read =>
  (value, name, findings) => {
    const word = wordOf(value);
    if (ON.includes(word) || OFF.includes(word)) return ON.includes(word);
    findings.push(unknown(name, value, String(strictest), "true or false"));
    return strictest;
  };

/** `words` holds each word in small letters with the value it stands for. `then`: what follows from the strictest one. */
const oneOf =
  (
    words: Readonly<Record<string, string>>,
    strictest: string,
    then = "",
    write = wordList(words),
  ): Read =>
  (value, name, findings) => {
    const known = ownField(words, wordOf(value));
    if (known !== undefined) return known;
    findings.push(`${unknown(name, value, `"${strictest}"`, write)}${then}`);
    return strictest;
  };

/** A word of its own in quotes. What opens something counts in no other form: a list, `false`. */
const isWord = (value: unknown): boolean => typeof value === "string";

/** Whether the commands of the shell are held to the folder. */
const confineShell: Read = (value, name, findings, beside) => {
  const known = ownField(CONFINE, wordOf(value));
  if (known === "required" || (known !== undefined && isWord(value))) return known;
  return oneOf({}, "required", NO_COMMAND, wordList(CONFINE))(value, name, findings, beside);
};

/** The network of the shell. Hosts that stand beside a word that Omega does not know stay open, and nothing else. */
const network: Read = (value, name, findings, beside) => {
  const known = ownField(NETWORK, wordOf(value));
  if (known === "none" || (known !== undefined && isWord(value))) return known;
  const hosts = itemsOf(ownField(beside, "egressAllowlist")) ?? [];
  if (!hosts.some((host) => typeof host === "string" && host.trim() !== ""))
    return oneOf({}, "none", NO_COMMAND, wordList(NETWORK))(value, name, findings, beside);
  findings.push(
    `${name} is ${shown(value)}, which Omega does not know, so only the hosts of egressAllowlist are open. Write ${wordList(NETWORK)}.${NO_COMMAND}`,
  );
  return "egress";
};
const NO_COMMAND = " Where this computer cannot hold to that, no command runs.";

function wordList(words: Readonly<Record<string, string>>): string {
  const names = [...new Set(Object.values(words))].map((word) => `"${word}"`);
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/** The items of a list, or of what stands in its place; `undefined` for a value that holds no names. */
function itemsOf(value: unknown): readonly unknown[] | undefined {
  if (Array.isArray(value)) return value;
  return typeof value === "string" || typeof value === "number" ? [value] : undefined;
}

const LIST = 'a list, as in ["a", "b"]';
const NAME = /^[\w.*?:/@+-]+$/u;

/**
 * `"a, b"` as one name holds for nothing, so a list that forbids gets the parts as well; the rule stays whole beside
 * them. `hasCommands` is set for rules on tools: `terminal_exec:cut -f1,2` has a comma of its own and is left as it is.
 */
function withParts(rule: string, hasCommands: boolean): readonly string[] {
  const parts = rule.split(",").flatMap((part) => part.trim() || []);
  if (parts.length < 2) return [rule];
  if (!hasCommands) return [rule, ...parts];
  const isCommand = rule.includes(":") && !parts.every((part) => part.includes(":"));
  const areNames = parts.every((part) => regExpTest(NAME, part));
  return areNames && !isCommand ? [rule, ...parts] : [rule];
}

/** The name of a tool, and hardly a word of a command: `terminal_exec`, `mcp__github__*`, `shell`, and not `run_all.sh`. */
const TOOL_NAME =
  /^(?:shell|bash|exec|recall|remember|forget|calculator|(?!.*\.[a-z]{1,4}$)[a-z][\w.-]*_[\w.*-]*)$/iu;
/** In a finding whose value counts as it stands: it makes no rule stricter, so no refusal gives it as its cause. */
const AS_WRITTEN = "as it is written";
/** Of a rule on tools (`unreadRules` in managed-settings.ts): a refusal by that rule says so itself, and one by another rule has nothing to do with it. */
export const RULE_NOT_READ = "which Omega cannot read to its end";

/**
 * Whether a rule on tools is a text of several names, or a name in quotes, which holds for nothing. A blank or a `;`
 * alone does not say that: a rule may also be a command, as `git push *`.
 */
function isNoToolRule(rule: string): boolean {
  const named = (text: string): boolean => regExpTest(TOOL_NAME, text);
  const [tool = ""] = rule.split(":");
  const words = tool.split(/[\s;|"'`]+/u).filter((word) => word !== "");
  if (words.length > 0 && words[0] !== tool && words.every(named)) return true;
  const more = rule.split(",").slice(1);
  return more.some((part) => part.includes(":") && named((part.split(":")[0] ?? "").trim()));
}
/** The id of a model has none of these characters. */
const isNoModel = (id: string): boolean => regExpTest(/[\s;|"'`]/u, id);
/** The name of an MCP server may have a blank. */
const isNoServer = (name: string): boolean => regExpTest(/[;|"\n\r]/u, name);

/**
 * `all` is what an unreadable part counts as: `"*"` for a list that forbids, nothing for one that permits. `hasCommands`
 * is set for rules that may hold a command, and so a comma of their own. `isNoName` finds a text that forbids nothing.
 */
const names =
  (all: "*" | undefined, hasCommands = false, isNoName?: (text: string) => boolean): Read =>
  (value, name, findings) => {
    const items = itemsOf(value);
    if (items === undefined) {
      findings.push(unknown(name, value, all === undefined ? "an empty list" : `["${all}"]`, LIST));
      return all === undefined ? [] : [all];
    }
    const written = items
      .filter((item) => !isLeftOpen(item))
      .map((item) => (typeof item === "number" ? String(item) : item));
    const partsOf = (item: unknown): readonly unknown[] =>
      all === "*" && typeof item === "string" ? withParts(item, hasCommands) : [item];
    const read = [...new Set(written.flatMap(partsOf))];
    const whole = written.filter(
      (item) => typeof item === "string" && item.includes(",") && partsOf(item).length === 1,
    );
    const withComma = !hasCommands || typeof value === "string" ? whole : [];
    if (withComma.length > 0)
      findings.push(
        `${name} has a name with a comma (${quoted(withComma)}), which counts as one name${all === undefined ? "" : `, ${AS_WRITTEN}`}. Write ${LIST}.`,
      );
    const single = written.flatMap((item) => {
      const [text, ...parts] = partsOf(item);
      return parts.length > 0 ? parts : [text];
    });
    const several = single.filter(
      (item) =>
        typeof item === "string" && !withComma.includes(item) && isNoName?.(item.trim()) === true,
    );
    if (several.length > 0)
      findings.push(
        `${name} has a text that is not one name (${quoted(several)}). It counts ${AS_WRITTEN}, so it may forbid nothing. Write ${LIST}.`,
      );
    const odd = read.filter((item) => typeof item !== "string");
    if (odd.length === 0) return read;
    findings.push(
      all === undefined
        ? leftOut(name, odd, LIST)
        : `${name} has items that are no names (${quoted(odd)}), so "${all}" counts in their place, the strictest value. Write ${LIST}.`,
    );
    const texts = read.filter((item) => typeof item === "string");
    return all === undefined ? texts : [...texts, all];
  };

/** A list of permitted words: an item that is none of them permits nothing. `least` counts when no item is known. */
const someOf =
  (words: Readonly<Record<string, string>>, least?: string): Read =>
  (value, name, findings) => {
    const items = itemsOf(value);
    const strictest = least === undefined ? "an empty list" : `["${least}"]`;
    if (items === undefined) {
      findings.push(unknown(name, value, strictest, `a list of ${wordList(words)}`));
      return least === undefined ? [] : [least];
    }
    const known = (item: unknown): string | undefined =>
      typeof item === "string" ? ownField(words, item.trim().toLowerCase()) : undefined;
    const odd = items.filter((item) => !isLeftOpen(item) && known(item) === undefined);
    const read = items.flatMap((item) => known(item) ?? []);
    if (odd.length > 0 && read.length === 0 && least !== undefined) {
      findings.push(
        `${name} has no item that Omega knows (${quoted(odd)}), so ${strictest} counts, the strictest value. Write ${wordList(words)}.`,
      );
      return [least];
    }
    if (odd.length > 0) findings.push(leftOut(name, odd, wordList(words)));
    return read;
  };

function quoted(items: readonly unknown[]): string {
  const more = items.length > 3 ? ` and ${items.length - 3} more` : "";
  return `${items.slice(0, 3).map(shown).join(", ")}${more}`;
}

const leftOut = (name: string, items: readonly unknown[], write: string): string =>
  `${name} has items that are not read (${quoted(items)}), so they are NOT in force. Write ${write}.`;

const wordsOf = (...words: readonly string[]): Readonly<Record<string, string>> =>
  Object.fromEntries(words.map((word) => [word, word]));
const NETWORK = {
  ...wordsOf("full", "egress", "none"),
  allowlist: "egress",
  off: "none",
  false: "none",
};
const CONFINE = { ...wordsOf("off", "auto", "required"), true: "required" };
const MODES = wordsOf("plan", "default", "auto-edit", "full-access");
const LOGIN = wordsOf("api-key", "oauth-browser", "oauth-device", "gateway", "custom");

const TOOLS: Readonly<Record<string, Read>> = {
  deny: names("*", true, isNoToolRule),
  ask: names("*", true, isNoToolRule),
  allow: names(undefined, true),
};
const PROFILE: Readonly<Record<string, Read>> = {
  mode: oneOf(MODES, "plan"),
  sandboxNetwork: network,
  egressAllowlist: names(undefined),
  tools: section(TOOLS, { deny: ["*"] }, "every tool is denied"),
};

/** No sign-in is permitted: what a rule on sign-ins counts as that cannot be read. */
const NO_LOGIN = { allowedLoginMethods: [], allowedProviders: [], allowedOrgIds: [] };
const SETTINGS: Readonly<Record<string, Read>> = {
  disableHooks: onOff(true),
  allowManagedHooksOnly: onOff(true),
  tools: section(TOOLS, { deny: ["*"] }, "every tool is denied"),
  mcp: section(
    {
      denylist: names("*", false, isNoServer),
      allowlist: names(undefined),
      allowedTransports: someOf(wordsOf("stdio", "http", "sse")),
      allowManagedOnly: onOff(true),
      pinSurface: onOff(true),
    },
    { allowManagedOnly: true },
    "only servers of the managed settings are permitted",
  ),
  auth: section(
    {
      allowedLoginMethods: someOf(LOGIN),
      allowedMethods: someOf(LOGIN),
      allowedOrgIds: names(undefined),
      allowedOrgs: names(undefined),
      allowedProviders: names(undefined),
    },
    NO_LOGIN,
    "no sign-in is permitted",
    readRequired,
  ),
  models: section(
    { denylist: names("*", false, isNoModel), allowlist: names(undefined) },
    { denylist: ["*"] },
    "every model is blocked",
  ),
  modes: section(
    {
      disableBypassMode: onOff(true),
      disableFullAccessMode: onOff(true),
      disableAutoMode: onOff(true),
      disableAutoEditMode: onOff(true),
      allowedModes: someOf(MODES, "plan"),
      defaultMode: oneOf(MODES, "plan"),
    },
    { allowedModes: ["plan"] },
    'only the mode "plan" is permitted',
  ),
  sandbox: section(
    {
      confineShell,
      confineMcp: onOff(true),
      network,
      egressAllowlist: names(undefined),
    },
    { confineShell: "required", network: "none" },
    "the shell is confined and has no network",
  ),
  permissionProfiles: (value) => value,
};

/** A block of settings. `strictest` counts for one that is no object, and `also` reads what a single value cannot say. */
function section(
  settings: Readonly<Record<string, Read>>,
  strictest: Fields,
  effect: string,
  also?: (block: Fields, name: string, findings: string[]) => void,
): Read {
  return (value, name, findings) => {
    // Some languages write an object without a key as `[]`. It holds no rule, and managed-settings-check.ts names it.
    if (Array.isArray(value) && value.length === 0) return value;
    if (!isFields(value)) {
      findings.push(
        `${name} is ${shown(value)} and no object, so ${effect}, the strictest value. Write its settings inside { }.`,
      );
      return strictest;
    }
    const block = readFields(value, settings, `${name}.`, findings);
    also?.(block, name, findings);
    return block;
  };
}

/** `forceLoginMethod` and `forceOrgId` have no strictest value of their own: then nothing satisfies the rule. */
function readRequired(auth: Fields, name: string, findings: string[]): void {
  const method = ownField(auth, "forceLoginMethod");
  if (!isLeftOpen(method)) {
    const known = ownField(LOGIN, wordOf(method));
    if (known !== undefined) auth["forceLoginMethod"] = known;
    else {
      findings.push(
        `${name}.forceLoginMethod is ${shown(method)}, which Omega does not know, so no sign-in is permitted, the strictest value. Write ${wordList(LOGIN)}.`,
      );
      delete auth["forceLoginMethod"];
      delete auth["allowedMethods"];
      auth["allowedLoginMethods"] = [];
    }
  }
  const org = ownField(auth, "forceOrgId");
  const one: unknown = Array.isArray(org) && org.length === 1 ? org[0] : org;
  if (isLeftOpen(org)) return;
  if (typeof one === "number" || (typeof one === "string" && !isLeftOpen(one)))
    auth["forceOrgId"] = String(one);
  else {
    findings.push(
      `${name}.forceOrgId is ${shown(org)}, which Omega does not know, so no organization is permitted, the strictest value. Write its id as a text.`,
    );
    delete auth["forceOrgId"];
    delete auth["allowedOrgs"];
    auth["allowedOrgIds"] = [];
  }
}

/** An empty word is none for these: it closes, as any other word that Omega does not know. */
const NEVER_EMPTY = new Set(["confineShell", "network", "sandboxNetwork"]);

function readFields(
  written: Fields,
  settings: Readonly<Record<string, Read>>,
  prefix: string,
  findings: string[],
): Fields {
  const read: Fields = { ...written };
  for (const key of Object.keys(settings)) {
    const value = ownField(written, key);
    if (!isLeftOpen(value) || (isWord(value) && NEVER_EMPTY.has(key)))
      read[key] = ownField(settings, key)?.(value, `${prefix}${key}`, findings, written);
  }
  return read;
}

/**
 * The settings with the reasons that their refusals give: a section with a value that Omega does not know names it, since
 * the rule that refuses does not stand in the file. A value that counts as it is written is no such reason.
 */
export function withUnknownValues<Settings extends object>(
  settings: Settings,
  sources: readonly { readonly file: string; readonly errors: readonly string[] }[],
): Settings {
  const named = { ...settings } as Fields;
  for (const section of ["tools", "mcp", "auth", "models", "modes"]) {
    const rules = ownField(settings, section);
    const unknownValues = sources.flatMap(({ file, errors }) =>
      errors
        .filter((text) => text.startsWith(`${section}.`) || text.startsWith(`${section} `))
        .filter((text) => !text.includes(AS_WRITTEN) && !text.includes(RULE_NOT_READ))
        .map((text) => `The managed settings in ${file}: ${text}`),
    );
    if (isFields(rules) && unknownValues.length > 0) named[section] = { ...rules, unknownValues };
  }
  return named as unknown as Settings;
}

/** The values of `written` as they count, and what is to be said of them. */
export function readManagedValues(written: Fields): ReadValues {
  const findings: string[] = [];
  const values = readFields(written, SETTINGS, "", findings);
  const telemetry = ownField(written, "telemetry");
  if (isFields(telemetry))
    values["telemetry"] = readFields(telemetry, { enabled: onOff(false) }, "telemetry.", findings);
  else if (!isLeftOpen(telemetry) && !ON.includes(wordOf(telemetry))) {
    if (!OFF.includes(wordOf(telemetry)))
      findings.push(`telemetry is ${shown(telemetry)} and no object, so it counts as off.`);
    values["telemetry"] = { enabled: false };
  }
  const profiles = ownField(written, "permissionProfiles");
  if (isFields(profiles)) {
    const read: Fields = { ...profiles };
    for (const name of Object.keys(profiles)) {
      const entry = ownField(profiles, name);
      if (isFields(entry))
        read[name] = readFields(entry, PROFILE, `permissionProfiles.${name}.`, findings);
    }
    values["permissionProfiles"] = read;
  }
  return { values, findings };
}
