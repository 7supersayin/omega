// In a file of its own: the chat asks this for `/provider add`, and needs nothing else of models-registry-command.ts at its start.
import { isLoopbackHost, isReservedBackendName } from "./model-registry-overlay.js";
import { isConnectVendor } from "./store.js";

/** A provider id from a base URL: `api.together.xyz` -> `together`, `127.0.0.1:8000` -> `local-8000`. */
export function providerIdFromBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (isLoopbackHost(url.hostname))
    return `local-${url.port || (url.protocol === "https:" ? "443" : "80")}`;
  const labels = url.hostname
    .toLowerCase()
    .split(".")
    .filter((label) => label !== "" && label !== "api" && label !== "www");
  const core = labels.length > 1 ? labels.slice(0, -1) : labels;
  const id =
    core
      .join("-")
      .replace(/[^a-z0-9._-]/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "custom";
  return isConnectVendor(id) || isReservedBackendName(id) ? `${id}-custom` : id;
}
