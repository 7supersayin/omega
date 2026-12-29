import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { noteCanonicalSignInRoute } from "../chat/backend-resolution.js";
import { decorateTurnError } from "../chat/auth-error-hint.js";
import { proxyWayOutOf } from "../connect/proxy-discover.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("canonical --model proxy recovery", () => {
  it("registers the CLIProxyAPI way-out for --model openai/<name>", () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-direct-proxy-route-"));
    roots.push(root);
    const codexHome = path.join(root, ".codex");
    const proxy = "http://127.0.0.1:8317/v1";
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(
      path.join(codexHome, "config.toml"),
      `model_provider = "cliproxyapi"\n[model_providers.cliproxyapi]\nbase_url = "${proxy}"\n`,
    );
    const env = { HOME: root, CODEX_HOME: codexHome } as NodeJS.ProcessEnv;
    noteCanonicalSignInRoute("openai/gpt-6-luna", "openai", env, true);
    const failure = "Model provider openai/gpt-6-luna failed: 401 Unauthorized";
    expect(decorateTurnError(failure)).toContain("Codex here uses a proxy at 127.0.0.1:8317");
    expect(proxyWayOutOf(failure)?.host).toBe("127.0.0.1:8317");
    noteCanonicalSignInRoute("openai/gpt-6-luna", "openai", env, false);
    expect(proxyWayOutOf(failure)).toBeUndefined();
  });
});
