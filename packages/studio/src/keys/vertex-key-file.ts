/**
 * Which Vertex AI key files Studio uses (one concern). Who named the file decides. The person who starts the server knows
 * where its tokens come from: such a file is used, and one line says where from when that is not Google. A project's env can
 * name a file too, and an opened project is not always the person's own. The request that Omega signs goes to the address in
 * that file, so there it has to be Google's or this machine's, or the one the person names in OMEGA_VERTEX_TOKEN_URL. A
 * project cannot do that for them: its env sets no name that begins with OMEGA_.
 */
import { readFileSync } from "node:fs";
import { VERTEX_CREDENTIAL_ENV_KEYS } from "@omega/core";
import { isGooglesOrHere, tokenServiceLine, webAddress } from "../google-token-address.js";
import { ownField } from "../own-fields.js";

type Env = Readonly<Record<string, string | undefined>>;

const OWN_ADDRESS_ENV = "OMEGA_VERTEX_TOKEN_URL";

let projectEnv: Env = {};
let isLaterStart = false;
const said = new Set<string>();

/** `applied`: the variables that the env of the project set in this process, those of the server left out. `isLater`: the worker of a save, when the server's output has the lines already. */
export function followProjectKeyFile(applied: Env, isLater = false): void {
  projectEnv = applied;
  isLaterStart = isLater;
  said.clear();
}

/** Why the key file that `model` would be called with is not used, in a sentence, or undefined. The server's output has it too, once for each start of the worker. The path stays out: what a project's env holds is masked in a run. */
export function refusedKeyFile(model: string, env: Env = process.env): string | undefined {
  if (!/^\s*vertex(?:-anthropic)?:/iu.test(model)) return undefined;
  const name = VERTEX_CREDENTIAL_ENV_KEYS.find((key) => env[key]?.trim());
  const file = name === undefined ? undefined : env[name]?.trim();
  if (name === undefined || file === undefined) return undefined;
  const tokenUri = tokenUriIn(file);
  if (ownField(projectEnv, name) !== env[name]) {
    const line = tokenServiceLine(tokenUri);
    if (line !== undefined && !isLaterStart) say(line);
    return undefined;
  }
  if (isGooglesOrHere(tokenUri) || isNamedByPerson(tokenUri, env)) return undefined;
  const refused = `The key file that this project's env names in ${name} is not used: it gets its tokens neither from Google nor from this machine. If they come from a token service of your company, set ${name} in your own environment instead, or ${OWN_ADDRESS_ENV} to the same address as in the file.`;
  say(refused);
  return refused;
}

function isNamedByPerson(tokenUri: unknown, env: Env): boolean {
  const own = webAddress(env[OWN_ADDRESS_ENV]?.trim());
  return own !== undefined && own.href === webAddress(tokenUri)?.href;
}

/** What the file says; nothing for one that cannot be read, because core says that itself. */
function tokenUriIn(file: string): unknown {
  try {
    const key: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof key === "object" && key !== null ? ownField(key, "token_uri") : undefined;
  } catch {
    return undefined;
  }
}

function say(line: string): void {
  if (said.has(line)) return;
  said.add(line);
  process.stderr.write(`omega: ${line}\n`);
}
