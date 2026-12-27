/** The accounts of `omega providers add` (providers.json), as the list "Accounts" shows them. Loaded when that list opens. */
import { keyStores } from "../key-stores.js";
import type { TuiModelOption } from "./types.js";

/** One row for each company in the files of `homes`, without those that the chat saved itself: they are in the list already. */
export async function providerAccounts(
  homes: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<readonly TuiModelOption[]> {
  const lists = await Promise.all(
    keyStores([...new Set(homes)], env).map(
      async ({ providerStore }) =>
        (await providerStore.list().catch(() => undefined))?.accounts ?? [],
    ),
  );
  const byVendor = new Map<string, TuiModelOption>();
  for (const { providerId, label, authMethod, provenance } of lists.flat()) {
    if (provenance === "connect-v1" || byVendor.has(providerId)) continue;
    byVendor.set(providerId, {
      vendor: providerId,
      label,
      defaultModel: "",
      configured: true,
      via: "connect",
      authMode: String(authMethod).startsWith("oauth") ? "oauth" : "apiKey",
    });
  }
  return [...byVendor.values()];
}
