/** What the list "Accounts" knows and does about a model server that the person added with its address. */
import { loadModelRegistry } from "../../connect/model-registry-overlay.js";

/** An address that the person gave before anybody asked for it, and where Esc leads back to. */
export interface GivenAddress {
  readonly address: string;
  readonly from: "menu" | "chat" | "accounts";
  /** The name of the saved server that gets another key. */
  readonly rekeyed?: string;
}

const find = (id: string, env: NodeJS.ProcessEnv, cwd?: string) =>
  loadModelRegistry({ env, ...(cwd !== undefined ? { projectRoot: cwd } : {}) }).providers.find(
    (provider) => provider.id === id.toLowerCase() && provider.layer === "global",
  );

/** Its address, or undefined for what is no server of the person's own list. */
export const addedAddress = (
  id: string,
  env: NodeJS.ProcessEnv,
  cwd?: string,
): string | undefined => find(id, env, cwd)?.baseUrl;

/** Whether it was added without a key of Omega's own, so that nobody signs out of it. */
export function isKeylessServer(id: string, env: NodeJS.ProcessEnv, cwd?: string): boolean {
  const server = find(id, env, cwd);
  return server !== undefined && !(server.auth !== undefined && "credential" in server.auth);
}

/** Asks it now, and says in one line whether it works. */
export async function testAdded(
  id: string,
  env: NodeJS.ProcessEnv,
  cwd?: string,
): Promise<string> {
  const address = addedAddress(id, env, cwd);
  if (address === undefined) return `${id} is no server that you added.`;
  const [{ askAddedProvider }, { saidOfAdded }] = await Promise.all([
    import("../../models-registry-command.js"),
    import("../../connect-address-command.js"),
  ]);
  const answer = await askAddedProvider(id, {
    env,
    ...(cwd !== undefined ? { cwd } : {}),
    timeoutMs: 8_000,
  });
  const { state, words } = saidOfAdded(new URL(address).host, answer);
  const next =
    state === "refused"
      ? " /login gives it another one."
      : state === "silent"
        ? " Start it, then try again. /model chooses another one."
        : "";
  return `${state === "works" ? "✓ " : ""}${words}.${next}`;
}

/** Takes a server whose key was deleted off the list, with its models. False when it stays: another file names it, or it could not be written. */
export async function forgetAdded(
  id: string,
  env: NodeJS.ProcessEnv,
  cwd?: string,
): Promise<boolean> {
  if (find(id, env, cwd) === undefined) return false;
  const { runModelRegistryArgv } = await import("./model-registry-slash.js");
  await runModelRegistryArgv(["providers", "remove", id, "--global", "--json"], {
    env,
    ...(cwd !== undefined ? { cwd } : {}),
  });
  return find(id, env, cwd) === undefined;
}
