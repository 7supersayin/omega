import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BUILTIN_ENDPOINTS, OPENAI_DEFAULT_MODELS, builtinModelRegistry } from "@omega/core";
import { describe, expect, it } from "vitest";
import { VENDOR_PROFILES } from "./vendor-metadata.js";

const source = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../${file}`, import.meta.url)), "utf8");

describe("OpenAI defaults", () => {
  it("uses one standard default in the registry and Connect", () => {
    expect(builtinModelRegistry().endpoint("openai", "api")?.defaultModel).toBe(
      OPENAI_DEFAULT_MODELS.standard,
    );
    expect(VENDOR_PROFILES.openai.defaultModel).toBe(OPENAI_DEFAULT_MODELS.standard);
  });

  it("keeps the editor server's previous model date-bounded", async () => {
    const { previousSmallOpenAiModel } = await import("@omega/core");
    expect(previousSmallOpenAiModel(new Date("2027-01-13T23:59:59Z"))).toBe("gpt-4o-mini");
    expect(previousSmallOpenAiModel(new Date("2027-01-14T00:00:00Z"))).toBeUndefined();
  });

  it("keeps the non-core Connect copy aligned", () => {
    expect(source("cli/src/chat/openai-small-model.ts")).toContain(
      `OPENAI_SMALL_MODEL = "${OPENAI_DEFAULT_MODELS.small}"`,
    );
    expect(source("agent-server/src/acp-server.ts")).toContain(
      `OPENAI_SMALL_MODEL = "${OPENAI_DEFAULT_MODELS.small}"`,
    );
  });

  it("has no retiring OpenAI model as a built-in endpoint default", () => {
    const retiring = new Set(["gpt-4o", "gpt-4o-mini", "openai/gpt-4o-mini"]);
    expect(
      BUILTIN_ENDPOINTS.filter((endpoint) => retiring.has(endpoint.defaultModel ?? "")).map(
        (endpoint) => endpoint.id,
      ),
    ).toEqual([]);
  });
});
