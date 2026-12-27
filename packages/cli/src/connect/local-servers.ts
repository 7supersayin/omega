// In a file of its own: the help of the chat, which every start holds, names these servers and needs nothing else of vendor-argument.ts.
import type { ConnectVendor } from "./store.js";
import { CONNECT_VENDORS, VENDOR_PROFILES } from "./vendor-metadata.js";

/**
 * The vendors whose model server answers with no key: a local Ollama or LM Studio (`VendorProfile.keyless`).
 * A key stored or set for one is still sent, for a server that asks for one.
 */
export const LOCAL_SERVER_VENDORS: readonly ConnectVendor[] = CONNECT_VENDORS.filter(
  (vendor) => VENDOR_PROFILES[vendor].keyless === true,
);

/** `ollama and lmstudio`. */
export function localServerVendorsText(): string {
  const names = [...LOCAL_SERVER_VENDORS];
  return names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
}

/**
 * The sentence every help page that speaks about credentials uses for the keyless vendors, so a page that says a
 * backend with no credential is refused also says which backends need none. help-keyless-claims.test.ts runs the
 * public help pages against it.
 */
export function localServerNote(): string {
  return `${localServerVendorsText()} ${LOCAL_SERVER_VENDORS.length === 1 ? "is a local model server and needs" : "are local model servers and need"} no key`;
}
