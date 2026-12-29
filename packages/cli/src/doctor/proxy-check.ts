import {
  discoverLocalToolProxies,
  readKeyFile,
  type ToolProxy,
} from "../connect/proxy-discover.js";
import { shownAddress } from "../connect/service-address.js";
import { quotedToCopy, wordToCopy } from "../copy-line.js";
import type { DoctorCheckResult } from "./checks.js";

const PROXY_PROBE_TIMEOUT_MS = 3_000;

const FILE_WORDS = {
  absent: "missing",
  outside: "not read: outside your home folder",
  others: "not read: others on this computer can change it",
  unfit: "holds no key",
} as const;

function credentialSource(proxy: ToolProxy, env: NodeJS.ProcessEnv): string {
  if (proxy.keyVariable !== undefined) {
    return `${proxy.keyVariable} (${env[proxy.keyVariable]?.trim() ? "present" : "not set"})`;
  }
  if (proxy.keyFile !== undefined) {
    const found = readKeyFile(proxy.keyFile, env);
    return `${proxy.keyFile} (${"key" in found ? "present" : FILE_WORDS[found.why]})`;
  }
  if (proxy.keyProgram !== undefined) return `${proxy.keyProgram} (not executed)`;
  if (proxy.key !== undefined || Object.keys(proxy.credentials ?? {}).length > 0)
    return "configured key (present)";
  return "no credential source detected";
}

function loginCommand(proxy: ToolProxy, env: NodeJS.ProcessEnv): string {
  const address = wordToCopy(shownAddress(proxy.baseUrl), "ADDRESS");
  if (proxy.keyVariable !== undefined)
    return `omega login ${address} --auth-env ${wordToCopy(proxy.keyVariable, "NAME")}`;
  // Only a file that Omega itself would read is named in a line to copy.
  if (proxy.keyFile !== undefined && "key" in readKeyFile(proxy.keyFile, env)) {
    const file = quotedToCopy(proxy.keyFile) ?? "KEY_FILE";
    return `cat ${file} | omega login ${address} --key-stdin`;
  }
  return `omega login ${address} --key-stdin`;
}

function probeAddress(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/u, "");
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/u, "");
    parsed.pathname = path.endsWith("/v1") ? `${path}/models` : `${path}/v1/models`;
    return parsed.toString();
  } catch {
    return `${trimmed}/v1/models`;
  }
}

async function probe(
  proxy: ToolProxy,
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch,
): Promise<DoctorCheckResult> {
  const source = credentialSource(proxy, env);
  const command = loginCommand(proxy, env);
  try {
    const response = await fetcher(probeAddress(proxy.baseUrl), {
      method: "GET",
      signal: AbortSignal.timeout(PROXY_PROBE_TIMEOUT_MS),
    });
    const status = response.status >= 500 ? "warn" : "ok";
    const auth =
      response.status === 401 || response.status === 403
        ? " · auth not sent (read-only probe)"
        : "";
    return {
      id: `proxy-${proxy.tool}`,
      group: "model",
      label: `${proxy.tool === "codex" ? "Codex" : "Claude Code"} proxy`,
      status,
      measured: `${shownAddress(proxy.baseUrl)} · credential: ${source} · reachable (HTTP ${response.status})${auth}`,
      expected: "a configured proxy address answers without executing its credential helper",
      fixCommand: command,
    };
  } catch (error) {
    const reason =
      error instanceof Error && error.name === "AbortError" ? "timed out" : "request failed";
    return {
      id: `proxy-${proxy.tool}`,
      group: "model",
      label: `${proxy.tool === "codex" ? "Codex" : "Claude Code"} proxy`,
      status: "warn",
      measured: `${shownAddress(proxy.baseUrl)} · credential: ${source} · unreachable (${reason})`,
      expected: "a configured proxy address answers without executing its credential helper",
      fixCommand: command,
    };
  }
}

export async function proxyDoctorChecks(
  env: NodeJS.ProcessEnv,
  customFetch: typeof fetch = fetch,
): Promise<readonly DoctorCheckResult[]> {
  const { proxies, unusable } = discoverLocalToolProxies(env);
  const rows = await Promise.all(
    proxies.map(async (proxy) => {
      // The discovery helper reads only config files. It never starts apiKeyHelper/auth.command.
      return await probe(proxy, env, customFetch);
    }),
  );
  const unusableRows = unusable.map(
    (entry): DoctorCheckResult => ({
      id: `proxy-${entry.tool}`,
      group: "model",
      label: `${entry.tool === "codex" ? "Codex" : "Claude Code"} proxy`,
      status: "warn",
      measured: `${entry.file} · ${entry.isNotRead === true ? "not read" : "unusable"}: ${entry.why}`,
      expected: "a valid proxy address in the tool configuration",
      fixHint:
        entry.isNotRead === true
          ? "keep the settings of the tool in a folder of your own in your home folder, then run omega doctor --proxy"
          : "fix the proxy address in the tool configuration, then run omega doctor --proxy",
    }),
  );
  return [...rows, ...unusableRows];
}
