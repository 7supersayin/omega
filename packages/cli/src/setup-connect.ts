/**
 * `omega setup` at a terminal: the ways to connect a model as a list, in the words of the chat. It only asks. What was chosen goes to
 * the same code as an answer that is typed (setup-command.ts), and nothing is saved here. Loaded when the list opens.
 */
import { incompleteApiKeyReason, pastedApiKey, spaceInKeyReason } from "./auth/pasted-api-key.js";
import { API_KEY_VENDOR_CHOICES, vendorOfApiKey } from "./chat/auth-actions.js";
import { compareNewest } from "./chat/tui/model-order.js";
import { looksLikeTypedKey } from "./chat/credential-value.js";
import type { ReusableLoginVendor } from "./chat/reusable-login.js";
import { oauthProviderMenuEntries } from "./chat/tui/auth-menu-offers.js";
import { isLocalServerVendor, type LocalServerVendor } from "./connect/local-server-probe.js";
import {
  baseUrlCharacterProblem,
  baseUrlProblem,
  isLoopbackHost,
  loadModelRegistry,
} from "./connect/model-registry-overlay.js";
import type { ConnectVendor } from "./connect/store.js";
import { VENDOR_PROFILES } from "./connect/vendor-metadata.js";
import { providerIdFromBaseUrl } from "./models-registry-command.js";
import { regExpReplace, regExpTest } from "./own-fields.js";
import { connectMethods } from "./chat/tui/connect-rows.js";
import { reuseMethodToVendor, type AuthMethod } from "./chat/tui/auth-menu-offers.js";
import type { ListLine, SetupScreens } from "./setup-list.js";
import { gatewayLoginForbidden } from "./sign-in-policy.js";
import { NO_KEY_TITLE, WAYS_WITHOUT_KEY, type WayWithoutKey } from "./chat/ways-without-key.js";

/** What was chosen. `acceptsTerms`: the terms of that company stood on the screen, and the answer was yes. */
export type SetupWay =
  | { readonly kind: "leave" }
  | { readonly kind: "stopped" }
  | {
      readonly kind: "plan";
      readonly vendor: ConnectVendor | "claude-code";
      readonly acceptsTerms: boolean;
    }
  | { readonly kind: "found"; readonly login: ReusableLoginVendor; readonly acceptsTerms: boolean }
  | {
      readonly kind: "key";
      readonly vendor: ConnectVendor;
      readonly key: string /** The model for an account without credit. */;
      readonly model?: string;
    }
  | { readonly kind: "local"; readonly vendor: LocalServerVendor }
  | { readonly kind: "service"; readonly service: OwnService }
  | { readonly kind: "gateway"; readonly key?: string };

export interface OwnService {
  readonly id: string;
  readonly address: string;
  /** Empty for a service that needs none. */
  readonly key: string;
  readonly model: string;
  /** The same service was added before: it gets the new key. */
  readonly isKnown: boolean;
  /** It gave its list of models. */
  readonly hasList: boolean;
  /** How it is talked to. */
  readonly kind: EndpointKind;
}

export interface SetupWaysHost {
  readonly screens: Pick<SetupScreens, "pick" | "fill">;
  readonly env: NodeJS.ProcessEnv;
  readonly workspaceRoot: string;
  /** The logins of other tools on this computer. */
  readonly found: readonly ReusableLoginVendor[];
  /** The model servers that answer on this computer. */
  readonly local: readonly LocalServerVendor[];
  /** Whether the terms of this company were accepted before. */
  readonly knowsTerms: (vendor: ConnectVendor) => boolean;
  readonly fetch?: typeof fetch;
  /** Begin at the plans (`--oauth`), or at the key of one company after it was refused. */
  readonly begin?: "plans" | { readonly keyOf: ConnectVendor };
}

type Way =
  | "free"
  | "key"
  | "gateway"
  | "others"
  | "service"
  | `plan:${Plan["vendor"]}`
  | `found:${ReusableLoginVendor}`
  | `local:${LocalServerVendor}`;
type Answer = Exclude<SetupWay, { readonly kind: "leave" }>;

/** The company whose terms hold for a login that was found. */
const FOUND_COMPANY: Readonly<Record<ReusableLoginVendor, ConnectVendor>> = {
  codex: "openai",
  "claude-code": "anthropic",
  "github-copilot": "github-copilot",
};
const TERMS_NAMES: Readonly<Record<ReusableLoginVendor, string>> = {
  codex: "ChatGPT",
  "claude-code": "Claude Code",
  "github-copilot": "GitHub Copilot",
};
const LOCAL_NAMES: Readonly<Record<LocalServerVendor, string>> = {
  ollama: "Ollama",
  lmstudio: "LM Studio",
};

export const SETUP_TITLE = "Connect a model";
export const OWN_ADDRESS_WORDS = "Another service with its own address";

/** The plans that most people have. A Claude plan is used through Claude Code here. */
const FIRST_PLANS: readonly (readonly [vendor: Plan["vendor"], method: AuthMethod])[] = [
  ["openai", "oauth-openai"],
  ["claude-code", "oauth-anthropic"],
  ["github-copilot", "oauth-github-copilot"],
];

/** The rows of the one card "Connect a model" (chat/tui/connect-rows.ts), in the same words and the same order. */
export function setupWayLines(
  found: readonly ReusableLoginVendor[],
  local: readonly LocalServerVendor[],
  hasGateway = true,
  ways: readonly WayWithoutKey[] = WAYS_WITHOUT_KEY,
): readonly ListLine<Way>[] {
  const rows = connectMethods(
    found.map((vendor) => ({ vendor, source: "file" as const })),
    local.map((vendor) => ({ vendor, label: LOCAL_NAMES[vendor] })),
    ways,
  ).filter(({ method }) => hasGateway || method !== "gateway");
  const width = Math.max(...rows.map(({ label }) => label.length)) + 2;
  return rows.map((row) => ({
    value: wayOf(row.method),
    words: `${row.label.padEnd(width)}${row.hint ?? ""}`,
    alsoCalled: [row.label],
  }));
}

/** What a row of the card does here. */
function wayOf(method: AuthMethod): Way {
  if (method === "apikey") return "key";
  if (method === "gateway" || method === "free") return method;
  if (method.startsWith("local:")) return method as `local:${LocalServerVendor}`;
  const login = reuseMethodToVendor(method);
  if (login !== undefined) return `found:${login}`;
  const plan = FIRST_PLANS.find(([, same]) => same === method);
  return plan === undefined ? "others" : `plan:${plan[0]}`;
}

const byName = <T>(lines: readonly ListLine<T>[]): readonly ListLine<T>[] =>
  [...lines].sort((one, other) =>
    one.words.localeCompare(other.words, "en", { sensitivity: "base" }),
  );

const otherNames = (vendor: ConnectVendor): readonly string[] => [
  vendor,
  ...(VENDOR_PROFILES[vendor]?.aliases ?? []),
];

/** Every company whose key can be pasted, by name. */
export function companyLines(): readonly ListLine<ConnectVendor>[] {
  return byName(
    API_KEY_VENDOR_CHOICES.filter(({ id }) => VENDOR_PROFILES[id].authKind !== "subscription").map(
      ({ id, label }) => ({
        value: id,
        words: label,
        alsoCalled: otherNames(id),
      }),
    ),
  );
}

interface Plan {
  readonly vendor: ConnectVendor | "claude-code";
  readonly terms: string;
}

/** Every plan and account to sign in with, by name. A Claude plan is used through Claude Code here, as when its name is typed. */
export function planLines(env: NodeJS.ProcessEnv): readonly ListLine<Plan>[] {
  return byName(
    oauthProviderMenuEntries(env)
      .filter(({ vendor }) => vendor !== "anthropic")
      .map(({ vendor, label, planLabel, termsNotice }) => ({
        value: { vendor, terms: termsNotice },
        words: label,
        alsoCalled: [
          planLabel,
          ...(vendor === "claude-code" ? ["anthropic", "claude"] : otherNames(vendor)),
        ],
      })),
  );
}

const STOPPED = { kind: "stopped" } as const;

/** Asks until one way is complete. Esc goes one step back each time, and from the first list it leaves. */
export async function chooseSetupWay(host: SetupWaysHost): Promise<SetupWay> {
  const { screens } = host;
  if (host.begin === "plans") return (await plan(host)) ?? { kind: "leave" };
  if (host.begin !== undefined) {
    const again = await keyOf(host, host.begin.keyOf);
    if (again !== undefined) return again;
  }
  const lines = setupWayLines(host.found, host.local, !gatewayLoginForbidden(host.env));
  let marked = 0;
  for (;;) {
    const way = await screens.pick(SETUP_TITLE, lines, { marked });
    if (way.kind === "back") return { kind: "leave" };
    if (way.kind === "stopped") return STOPPED;
    marked = lines.findIndex(({ value }) => value === way.value);
    const answer = await take(way.value, host);
    if (answer !== undefined) return answer;
  }
}

/** Undefined is one step back. */
async function take(way: Way, host: SetupWaysHost): Promise<Answer | undefined> {
  switch (way) {
    case "free":
      return await withoutKey(host);
    case "key":
      return await pasteKey(host);
    case "gateway":
      return await gateway(host);
    case "service":
      return await ownService(host);
    case "others":
      return await others(host);
    default: {
      const [kind, name] = way.split(":") as ["plan" | "found" | "local", string];
      if (kind === "local") return { kind: "local", vendor: name as LocalServerVendor };
      if (kind === "found") return await foundLogin(host, name as ReusableLoginVendor);
      return await signIn(host, planLines(host.env).find(({ value }) => value.vendor === name)!);
    }
  }
}

/** Behind "Something else": a service with its own address, and every account that does not stand on the card. */
async function others(host: SetupWaysHost): Promise<Answer | undefined> {
  const lines: readonly ListLine<ListLine<Plan> | "service">[] = [
    { value: "service", words: OWN_ADDRESS_WORDS },
    ...planLines(host.env)
      .filter(({ value }) => !FIRST_PLANS.some(([vendor]) => vendor === value.vendor))
      .map((line) => ({ ...line, value: line })),
  ];
  let marked = 0;
  for (;;) {
    const picked = await host.screens.pick("Something else", lines, { filters: true, marked });
    if (picked.kind === "stopped") return STOPPED;
    if (picked.kind === "back") return undefined;
    marked = lines.findIndex(({ value }) => value === picked.value);
    const answer =
      picked.value === "service" ? await ownService(host) : await signIn(host, picked.value);
    if (answer !== undefined) return answer;
  }
}

/** Shows the terms of a company once. */
async function accepts(
  host: SetupWaysHost,
  vendor: ConnectVendor,
  name: string,
  terms: string,
): Promise<"yes" | "known" | "back" | "stopped"> {
  if (terms === "" || host.knowsTerms(vendor)) return "known";
  const answer = await host.screens.pick(
    `The terms of ${name}`,
    [
      { value: true, words: "Yes, go on" },
      { value: false, words: "No, go back" },
    ],
    { note: terms },
  );
  if (answer.kind === "stopped") return "stopped";
  return answer.kind === "picked" && answer.value ? "yes" : "back";
}

async function plan(host: SetupWaysHost): Promise<Answer | undefined> {
  const lines = planLines(host.env);
  let marked = 0;
  for (;;) {
    const picked = await host.screens.pick("Which account do you have?", lines, {
      filters: true,
      marked,
    });
    if (picked.kind === "stopped") return STOPPED;
    if (picked.kind === "back") return undefined;
    marked = lines.findIndex(({ value }) => value.vendor === picked.value.vendor);
    const answer = await signIn(host, lines[marked]!);
    if (answer !== undefined) return answer;
  }
}

/** One account: its terms, once. */
async function signIn(
  host: SetupWaysHost,
  { value: { vendor, terms }, words }: ListLine<Plan>,
): Promise<Answer | undefined> {
  if (vendor === "claude-code") return { kind: "plan", vendor, acceptsTerms: false };
  const answer = await accepts(host, vendor, words, terms);
  if (answer === "stopped") return STOPPED;
  return answer === "back" ? undefined : { kind: "plan", vendor, acceptsTerms: answer === "yes" };
}

async function foundLogin(
  host: SetupWaysHost,
  login: ReusableLoginVendor,
): Promise<Answer | undefined> {
  if (login === "claude-code") return { kind: "found", login, acceptsTerms: false };
  const company = FOUND_COMPANY[login];
  const terms =
    oauthProviderMenuEntries(host.env).find(({ vendor }) => vendor === company)?.termsNotice ?? "";
  const answer = await accepts(host, company, TERMS_NAMES[login], terms);
  if (answer === "stopped") return STOPPED;
  return answer === "back" ? undefined : { kind: "found", login, acceptsTerms: answer === "yes" };
}

/** Where a key is made without paying, or a program for this computer. */
async function withoutKey(host: SetupWaysHost): Promise<Answer | undefined> {
  const { screens } = host;
  const lines = WAYS_WITHOUT_KEY.map((value) => ({ value, words: `${value.name}: ${value.says}` }));
  let marked = 0;
  for (;;) {
    const picked = await screens.pick(NO_KEY_TITLE, lines, { marked });
    if (picked.kind === "stopped") return STOPPED;
    if (picked.kind === "back") return undefined;
    const way = picked.value;
    marked = WAYS_WITHOUT_KEY.indexOf(way);
    if (isLocalServerVendor(way.vendor)) {
      const ready = await screens.pick(
        `${way.name} runs a model on this computer`,
        [{ value: true, words: `${way.name} runs now: use it` }],
        {
          note: `Install it from ${way.page} In another terminal: ${way.command}`,
        },
      );
      if (ready.kind === "stopped") return STOPPED;
      if (ready.kind === "picked") return { kind: "local", vendor: way.vendor };
      continue;
    }
    const answer = await keyOf(
      host,
      way.vendor,
      `Make a key at ${way.page} and copy it. ${way.says}`,
    );
    if (answer?.kind === "key" && way.model !== undefined) return { ...answer, model: way.model };
    if (answer !== undefined) return answer;
  }
}

const NO_KEY = "There is no key yet. Paste it, or press Esc to go back.";

/** One hidden field. Most keys say by how they begin whose they are; only for the others the company is asked. */
async function pasteKey(host: SetupWaysHost): Promise<Answer | undefined> {
  for (;;) {
    const filled = await host.screens.fill("Paste your API key", {
      hidden: true,
      check: (text) => {
        const key = pastedApiKey(text);
        if (key === "") return NO_KEY;
        const vendor = vendorOfApiKey(key);
        return vendor === undefined ? spaceInKeyReason(key) : incompleteApiKeyReason(vendor, key);
      },
    });
    if (filled.kind === "stopped") return STOPPED;
    if (filled.kind === "back") return undefined;
    const key = pastedApiKey(filled.text);
    const vendor = vendorOfApiKey(key);
    if (vendor !== undefined) return { kind: "key", vendor, key };
    const picked = await host.screens.pick("Whose key is it?", companyLines(), { filters: true });
    if (picked.kind === "stopped") return STOPPED;
    if (picked.kind === "picked") return { kind: "key", vendor: picked.value, key };
  }
}

async function keyOf(
  { screens }: SetupWaysHost,
  vendor: ConnectVendor,
  note?: string,
): Promise<Answer | undefined> {
  const filled = await screens.fill(`Paste your key of ${VENDOR_PROFILES[vendor].label}`, {
    hidden: true,
    ...(note !== undefined ? { note } : {}),
    check: (text) =>
      pastedApiKey(text) === "" ? NO_KEY : incompleteApiKeyReason(vendor, pastedApiKey(text)),
  });
  if (filled.kind === "stopped") return STOPPED;
  return filled.kind === "back"
    ? undefined
    : { kind: "key", vendor, key: pastedApiKey(filled.text) };
}

/** An address as people write it: without `https://`, or with the end that the documentation of a service shows. */
export function serviceAddress(typed: string): string {
  const text = typed.trim();
  const isLocal = regExpTest(/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:\/|$)/iu, text);
  const whole = regExpTest(/^[a-z][a-z\d+.-]*:\/\//iu, text)
    ? text
    : `${isLocal ? "http" : "https"}://${text}`;
  return whole.replace(/\/(?:chat\/completions|models)\/*$/iu, "").replace(/\/+$/u, "");
}

/** Whether what stands in the open field for an address is a key. */
export function isKeyNotAddress(text: string): boolean {
  return vendorOfApiKey(text.trim()) !== undefined || looksLikeTypedKey(text);
}

function addressProblem(typed: string): string | undefined {
  if (typed === "") return "There is no address yet. Paste it, or press Esc to go back.";
  if (isKeyNotAddress(typed))
    return "That looks like a key. First the address, such as https://api.example.com/v1";
  const address = serviceAddress(typed);
  const problem = baseUrlCharacterProblem(address) ?? baseUrlProblem(address);
  return problem === undefined ? undefined : `The address ${problem}.`;
}

/** What answers no chat stands behind the others. */
const NO_CHAT = /embed|whisper|\btts\b|transcri|dall-?e|image|moderation|rerank|speech|audio/iu;

type Listed =
  | {
      readonly models: readonly string[];
      /** Where it answered, and how it is talked to. */
      readonly address: string;
      readonly kind: EndpointKind;
    }
  | { readonly why: string; readonly asksForKey: boolean; readonly hasNoList: false }
  | {
      readonly why: string;
      readonly asksForKey: false;
      readonly hasNoList: true;
      readonly address: string;
      readonly kind: EndpointKind;
    };

/** Asks the service for its models, before anything is saved. */
async function modelsOf(
  host: SetupWaysHost,
  id: string,
  address: string,
  key: string,
): Promise<Listed> {
  const name = new URL(address).host;
  const { baseUrl, answer, hasNoList } = await findServer(
    { id, baseUrl: address, key },
    { env: host.env, ...(host.fetch !== undefined ? { fetch: host.fetch } : {}) },
  );
  if (hasNoList !== undefined)
    return {
      why: `${name} gave no list of models.`,
      asksForKey: false,
      hasNoList: true,
      address: baseUrl,
      kind: hasNoList.kind,
    };
  if (!answer.ok) {
    const status = statusOf(answer);
    if (answer.refused === true) return { why: answer.error, asksForKey: false, hasNoList: false };
    if (status === 401 || status === 403)
      return {
        why: key === "" ? `${name} wants a key.` : `${name} did not accept this key.`,
        asksForKey: true,
        hasNoList: false,
      };
    return {
      why:
        status === undefined
          ? `${name} did not answer. Is the address right, and is the service running?`
          : `${name} answered with an error (${status}).`,
      asksForKey: false,
      hasNoList: false,
    };
  }
  const models = answer.models.filter(({ hidden }) => hidden !== true).map((model) => model.id);
  return {
    address: baseUrl,
    kind: answer.kind,
    models: [
      ...models.filter((model) => !regExpTest(NO_CHAT, model)).sort(compareNewest),
      ...models.filter((model) => regExpTest(NO_CHAT, model)),
    ],
  };
}

/** The name of a service is made of its address. One that another address has already gets a number. */
function serviceName(
  { env, workspaceRoot }: SetupWaysHost,
  address: string,
): { readonly id: string; readonly isKnown: boolean } {
  const wanted = providerIdFromBaseUrl(address);
  const providers = loadModelRegistry({ env, projectRoot: workspaceRoot }).providers;
  for (let number = 1; ; number += 1) {
    const id = number === 1 ? wanted : `${wanted}-${number}`;
    const other = providers.find((provider) => provider.id === id);
    if (other === undefined) return { id, isKnown: false };
    if (other.layer === "global" && other.baseUrl === address) return { id, isKnown: true };
  }
}

/** Its address, its key, its model: three short questions. What does not answer is asked for again, and nothing is saved. */
async function ownService(host: SetupWaysHost): Promise<Answer | undefined> {
  const { screens } = host;
  let note = "Such as https://api.example.com/v1 or http://localhost:8000/v1";
  let from = "";
  for (;;) {
    const typed = await screens.fill("The address of the service", {
      check: addressProblem,
      hidden: isKeyNotAddress,
      note,
      from,
    });
    if (typed.kind === "stopped") return STOPPED;
    if (typed.kind === "back") return undefined;
    from = typed.text;
    const address = serviceAddress(from);
    const { host: name, hostname } = new URL(address);
    let keyNote = isLoopbackHost(hostname)
      ? "Most services on this computer need none: press Enter."
      : "Press Enter if it needs none.";
    for (;;) {
      const filled = await screens.fill(`The key for ${name}`, {
        hidden: true,
        note: keyNote,
        check: (text) => spaceInKeyReason(pastedApiKey(text)),
      });
      if (filled.kind === "stopped") return STOPPED;
      if (filled.kind === "back") break;
      const key = pastedApiKey(filled.text);
      const service = serviceName(host, address);
      const listed = await modelsOf(host, service.id, address, key);
      if (!("models" in listed) && !listed.hasNoList) {
        if (listed.asksForKey) {
          keyNote = listed.why;
          continue;
        }
        note = listed.why;
        break;
      }
      const model =
        "models" in listed
          ? await pickModel(screens, name, listed.models)
          : await nameModel(screens, listed.why);
      if (model.kind === "stopped") return STOPPED;
      if (model.kind === "back") continue;
      return {
        kind: "service",
        service: {
          ...serviceName(host, listed.address),
          hasList: "models" in listed,
          address: listed.address,
          kind: listed.kind,
          key,
          model: model.kind === "picked" ? model.value : model.text,
        },
      };
    }
  }
}

const pickModel = (screens: SetupWaysHost["screens"], name: string, models: readonly string[]) =>
  screens.pick(
    `Which model of ${name}?`,
    models.map((value) => ({ value, words: value })),
    { filters: models.length > 9 },
  );

const nameModel = (screens: SetupWaysHost["screens"], why: string) =>
  screens.fill("The name of the model", {
    note: why,
    hidden: isKeyNotAddress,
    check: (text) =>
      text === ""
        ? "There is no name yet."
        : isKeyNotAddress(text)
          ? "That looks like a key, not like the name of a model."
          : undefined,
  });

async function gateway({ screens }: SetupWaysHost): Promise<Answer | undefined> {
  for (;;) {
    const way = await screens.pick("Future AGI gateway", [
      { value: "browser" as const, words: "Sign in with the browser" },
      { value: "key" as const, words: "Paste its key" },
    ]);
    if (way.kind === "stopped") return STOPPED;
    if (way.kind === "back") return undefined;
    if (way.value === "browser") return { kind: "gateway" };
    const filled = await screens.fill("Paste your key of the Future AGI gateway", {
      hidden: true,
      check: (text) => (pastedApiKey(text) === "" ? NO_KEY : spaceInKeyReason(pastedApiKey(text))),
    });
    if (filled.kind === "stopped") return STOPPED;
    if (filled.kind === "filled") return { kind: "gateway", key: pastedApiKey(filled.text) };
  }
}

const SAID_ELSEWHERE: readonly (readonly [RegExp, string])[] = [
  [/^(?:Stored|Imported) \S+ [^\n]*\n$/u, "✓ Signed in.\n"],
  [/^ {2}Stored {2}: [^\n]*\n/gmu, ""],
  [/^Global default backend unchanged \([^\n]*?\)\. ?/u, ""],
  [/ \([^()\n]*config\.json\)/u, ""],
  [/\bNext: omega chat\n$/u, "Next: omega\n"],
];

/** The output of the code that saves, without the places of Omega's own files: a person who picked from the list never asked for them. */
export function withoutPlaces<Out extends { write(text: string): unknown }>(out: Out): Out {
  return new Proxy(out, {
    get: (target, name) => {
      if (name !== "write") {
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === "function" ? (value.bind(target) as unknown) : value;
      }
      return (text: string): unknown => {
        const words = SAID_ELSEWHERE.reduce(
          (left, [place, instead]) => regExpReplace(left, place, instead),
          text,
        );
        return words.trim() === "" && text.trim() !== "" ? true : target.write(words);
      };
    },
  });
}
import { type EndpointKind, findServer, statusOf } from "./connect/ask-address.js";
