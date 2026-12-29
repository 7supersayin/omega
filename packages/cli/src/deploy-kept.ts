// What a deploy to a control plane does with the settings and secrets that the live version has. An empty `env` or `secretRefs` in the create
// clears them; one that is left out stays as it is. Who gives no setting and no secret means to keep them all, so both are left out. Who gives
// some gives the whole set, and what falls away is named. An older server takes the same create and clears all the same, so nothing is called
// kept unless the server says that it keeps, and the new version has it. The names come out of the answers that the deploy reads anyway.
// Names only: no value is read here, and none is printed.
import { createHash } from "node:crypto";
import type { DeployFetch } from "@omega/agent-server";
import { ownField, regExpTest } from "./own-fields.js";

/** `--no-studio` travels as this setting; the page has an option of its own, so it is not named among the settings. */
const STUDIO_OFF = "OMEGA_SERVE_NO_STUDIO";
/** As much of an answer as the deploy itself reads. */
const MOST_BYTES = 1_048_576;

interface Names {
  readonly env: readonly string[];
  readonly secrets: readonly string[];
}

/** What this deploy was given: by its options, and by the environment that the project's own langgraph.json names. */
export interface GivenSettings {
  readonly env: Readonly<Record<string, string>>;
  readonly secretRefs: readonly string[];
  /** Secrets sent by value; only whether there are some counts here. */
  readonly secrets: Readonly<Record<string, string>>;
  readonly noStudio: boolean;
}

/** What the person is told after the deploy: a line on what stayed, lines on what is gone, and the same names as fields for --json. */
export interface SettingsTold {
  readonly kept: readonly string[];
  readonly gone: readonly string[];
  readonly json: Readonly<Record<string, unknown>>;
}
const NOTHING_TOLD: SettingsTold = { kept: [], gone: [], json: {} };

export interface DeploySettings {
  /** Nothing was given, so the create leaves both fields out. */
  readonly leavesOut: boolean;
  /** The transport of this deploy, with that create, and with an ear for the names in what comes back. */
  through(next: DeployFetch): DeployFetch;
  /** The words for a refusal of a secret that would stay, but whose value the server no longer has; undefined for every other one. */
  refusal(body: unknown): string | undefined;
  /** `rollback` gives the command that goes back to a version. */
  told(revision: number, rollback: (revision: number) => string): Promise<SettingsTold>;
}

const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? ownField(value, key) : undefined;
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const namesIn = (value: unknown): string[] =>
  listOf(value).filter(
    (item): item is string =>
      typeof item === "string" && regExpTest(/^[A-Za-z_][A-Za-z0-9_]*$/u, item),
  );
const isRevision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 1;
const count = ({ env, secrets }: Names): number => env.length + secrets.length;

/** The names a deployment's answer gives for one of its versions; undefined where it gives none. */
function namesOf(answer: unknown, revision: number): Names | undefined {
  const one = listOf(field(answer, "revisions")).find(
    (item) => field(item, "revision") === revision,
  );
  const env = field(one, "env");
  const refs = field(one, "secretRefs");
  if (env === undefined && refs === undefined) return undefined;
  const secrets = namesIn(refs).sort();
  const settings = namesIn(env !== null && typeof env === "object" ? Object.keys(env) : []).sort();
  // A name in both is a secret.
  return {
    env: settings.filter((name) => name !== STUDIO_OFF && !secrets.includes(name)),
    secrets,
  };
}

/** The version that this one follows: the live one, else the one that ran last, else the newest, which never ran. */
function versionBefore(
  created: unknown,
  last: unknown,
  revision: number,
): { readonly revision: number; readonly ran: boolean } | undefined {
  const live = field(created, "liveRevision");
  if (isRevision(live) && live !== revision) return { revision: live, ran: true };
  const earlier = listOf(field(last, "revisions"))
    .map((item) => ({
      revision: Number(field(item, "revision")),
      liveAt: String(field(item, "liveAt") ?? ""),
      failed: field(item, "status") === "failed",
    }))
    .filter((one) => isRevision(one.revision) && one.revision < revision)
    .sort((one, other) => other.revision - one.revision);
  const ran = earlier.filter((one) => one.liveAt !== "");
  if (ran.length > 0)
    return {
      revision: ran.reduce((one, other) => (other.liveAt > one.liveAt ? other : one)).revision,
      ran: true,
    };
  const newest = earlier[0];
  return newest === undefined
    ? undefined
    : { revision: newest.revision, ran: live !== null && !newest.failed };
}

/** "BYHAND, TONE, WORD (secret)" */
function shown({ env, secrets }: Names): string {
  return [...env, ...secrets.map((name) => `${name} (secret)`)].join(", ");
}

/** The names as --json has them. */
const fields = ({ env, secrets }: Names) => ({ settings: env, secrets });

/** The options that give these names again. */
function optionsFor({ env, secrets }: Names): string {
  return [
    ...env.map((name) => `--env ${name}=...`),
    ...secrets.map((name) => `--secret ${name}`),
  ].join(" ");
}

/** The create without the two fields. Its key is another one than that of the create that clears them, else the answer to that one comes back. */
function withoutSettings(init: RequestInit): RequestInit {
  const {
    env: _env,
    secretRefs: _secretRefs,
    ...body
  } = JSON.parse(init.body as string) as Record<string, unknown>;
  const headers = new Headers(init.headers);
  const material = `${headers.get("idempotency-key")} keeps the settings`;
  const digest = createHash("sha256").update(material).digest("hex").slice(0, 40);
  headers.set("idempotency-key", `omega-deploy-${digest}`);
  return { ...init, headers, body: JSON.stringify(body) };
}

/** The JSON of an answer, read beside the deploy, which reads the answer itself; undefined when it is none or too large. */
async function jsonBeside(response: Response): Promise<unknown> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = response.clone().body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (let bytes = 0; reader !== undefined && bytes <= MOST_BYTES; ) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode()) as unknown;
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    void reader?.cancel().catch(() => undefined);
  }
}

export function settingsOfDeploy(given: GivenSettings): DeploySettings {
  // Never fill the set up with settings that were read: the server shows "[redacted]" for every value, and that would become the value.
  const leavesOut =
    !given.noStudio &&
    Object.keys(given.env).length + given.secretRefs.length + Object.keys(given.secrets).length ===
      0;
  let created: Promise<unknown> | undefined;
  let read: Promise<unknown> | undefined;
  return {
    leavesOut,
    through: (next) => async (url, init) => {
      const creates = init.method === "POST";
      const response = await next(url, creates && leavesOut ? withoutSettings(init) : init);
      // 200 to a create: its key is known and nothing new was made, so there is nothing to compare.
      if (creates)
        created = response.ok && response.status !== 200 ? jsonBeside(response) : undefined;
      else if (response.ok) read = jsonBeside(response);
      return response;
    },
    refusal: (body) => {
      const error = field(body, "error");
      const detail = field(error, "detail");
      const names = namesIn(field(detail, "names"));
      if (field(detail, "reason") !== "released" || names.length === 0) return undefined;
      const one = names.length === 1;
      const it = one ? "it" : "them";
      return (
        `Nothing was deployed. ${names.join(", ")} got ${one ? "its value" : "their values"} with an earlier deploy, and the server no longer has ${it}: a version that never ran keeps none. ` +
        `Give ${it} again: in the .env file that "env" in langgraph.json names, or, when the workspace has ${one ? "a secret of that name" : "secrets of these names"}, with ${optionsFor({ env: [], secrets: names })}. ` +
        `To go on without ${it}, name what the new version is to have, with --env or --secret, or, as long as no version ever ran, start over with omega deploy teardown.`
      );
    },
    told: async (revision, rollback) => {
      if (created === undefined) return NOTHING_TOLD;
      const first = await created;
      const latest = await read;
      const last = field(latest, "revisions") === undefined ? first : latest;
      const from = versionBefore(first, last, revision);
      const before = from === undefined ? undefined : namesOf(last, from.revision);
      const now = namesOf(last, revision);
      if (from === undefined || before === undefined || now === undefined) return NOTHING_TOLD;
      const there = new Set([...now.env, ...now.secrets]);
      const isThere = (name: string): boolean => there.has(name);
      const kept = { env: before.env.filter(isThere), secrets: before.secrets.filter(isThere) };
      const gone = {
        env: before.env.filter((name) => !isThere(name)),
        secrets: before.secrets.filter((name) => !isThere(name)),
      };
      const them = count(gone) === 1 ? "it" : "them";
      const back = from.ran
        ? `, or go back to revision ${from.revision}: ${rollback(from.revision)}`
        : ".";
      const waysBack = [
        `To get ${them} back, add ${optionsFor(gone)} to the same deploy${back}`,
        ...(gone.secrets.length === 0
          ? []
          : [
              "--secret takes a value that is stored on the control plane; one that came from a .env file has to come from there again.",
            ]),
      ];
      if (!leavesOut)
        return count(gone) === 0
          ? NOTHING_TOLD
          : {
              kept: [],
              gone: [`Not passed any more, so gone now: ${shown(gone)}.`, ...waysBack],
              json: { notPassed: fields(gone) },
            };
      const keeps = field(field(last, "redeploy"), "keepEnv") === true;
      const isKept = keeps && count(kept) > 0;
      const why = !keeps
        ? "This server does not keep settings between deploys. "
        : from.ran
          ? ""
          : `Revision ${from.revision} never ran, so its settings were not kept. `;
      const fromRevision = from.revision;
      return {
        kept: isKept ? [`Kept from revision ${fromRevision}: ${shown(kept)}`] : [],
        gone: count(gone) === 0 ? [] : [`${why}Gone now: ${shown(gone)}.`, ...waysBack],
        json: {
          ...(isKept ? { kept: { fromRevision, ...fields(kept) } } : {}),
          ...(count(gone) === 0 ? {} : { gone: { fromRevision, ...fields(gone) } }),
        },
      };
    },
  };
}
