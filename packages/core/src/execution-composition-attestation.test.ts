import { describe, expect, it } from "vitest";

import { createCanonicalAgentController } from "./canonical-agent-controller.js";
import {
  OMEGA_EXECUTION_COMPOSITION_ATTESTATION_PROTOCOL,
  assertLiveOmegaExecutionCompositionAttestation,
  assertOmegaExecutionCompositionAttestation,
  createCanonicalOmegaExecutionCompositionAttestation,
  createNonCanonicalOmegaExecutionCompositionAttestation,
  isLiveOmegaExecutionCompositionAttestation,
  omegaExecutionCompositionAttestationToJson,
  parseOmegaExecutionCompositionAttestationJson
} from "./execution-composition-attestation.js";
import { ProviderRegistry } from "./models.js";
import { ToolRegistry } from "./tools.js";
import type { AgentSpec, JsonObject, ModelProvider, ToolDefinition } from "./types.js";

const LOCAL_SURFACE = {
  surfaceName: "fixture-local",
  presentationMode: "fixture-presentation/v1",
  transportMode: "fixture-transport/v1"
} as const;

function fixtureController(tool: Partial<ToolDefinition> = {}) {
  const provider: ModelProvider = {
    id: "fixture-model",
    supports: ["text"],
    async generate() {
      return { content: "fixture response" };
    }
  };
  const tools = new ToolRegistry().register({
    name: "fixture_read",
    description: "Read a deterministic fixture.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false
    },
    annotations: {
      readOnly: true,
      approval: { mode: "never", reason: "Hermetic fixture." }
    },
    execute: () => ({ ok: true }),
    ...tool
  });
  return createCanonicalAgentController({
    runtimeOptions: {
      providers: new ProviderRegistry().register(provider),
      tools,
      sandboxFactory: () => ({
        mode: "local",
        run: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false }),
        readFile: async () => "",
        writeFile: async () => {},
        listFiles: async () => [],
        deleteFile: async () => {}
      })
    },
    organProfileId: "omega-organ-profile/execution-composition-test-v1",
    budgetMode: "unbounded"
  });
}

function fixtureAgent(instructions = "Use the fixture tool and report what you observed."): AgentSpec {
  return {
    id: "execution-composition-test",
    name: "Execution Composition Test",
    instructions,
    model: "fixture-model",
    tools: ["fixture_read"]
  };
}

describe("execution composition attestation", () => {
  it("derives and seals the live controller, runtime, prompt, tool, provider, and surface state", () => {
    const controller = fixtureController();
    const attestation = createCanonicalOmegaExecutionCompositionAttestation({
      controller,
      agent: fixtureAgent(),
      mountedToolNames: ["fixture_read"],
      executionId: "execution-1",
      surface: LOCAL_SURFACE,
      modelRoute: {
        providerId: "fixture-model",
        retryPolicy: { maxRetries: 3 }
      },
      memoryContext: {
        mode: "in-memory",
        durability: "none",
        workspaceId: "workspace-1"
      },
      societyDeclaration: {
        mode: "single-agent",
        delegateToolMounted: false
      },
      sandboxIdentity: {
        kind: "local",
        workspaceId: "workspace-1"
      },
      rsi: {
        enabled: true,
        state: { revision: "rsi-state-1" }
      }
    });

    expect(attestation).toMatchObject({
      protocol: OMEGA_EXECUTION_COMPOSITION_ATTESTATION_PROTOCOL,
      evidenceClass: "execution-composition",
      canonicality: "canonical",
      executionId: "execution-1",
      observedAtStage: "pre-dispatch",
      surface: LOCAL_SURFACE,
      composition: {
        controller: {
          protocol: controller.receipt.protocol,
          version: controller.receipt.version,
          fingerprint: controller.receipt.fingerprint
        },
        runtime: {
          engine: "OmegaRuntime",
          version: "omega-runtime/v1",
          implementationRevision: expect.stringMatching(/^[a-f0-9]{64}$/)
        },
        tools: {
          count: 1,
          inventoryHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          implementationHash: expect.stringMatching(/^[a-f0-9]{64}$/)
        },
        model: {
          agentModel: "fixture-model",
          providerId: "fixture-model",
          providerImplementationRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
          routeConfigHash: expect.stringMatching(/^[a-f0-9]{64}$/)
        },
        rsi: {
          enabled: true,
          stateHash: expect.stringMatching(/^[a-f0-9]{64}$/)
        }
      },
      compositionFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      attestationFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/)
    });
    expect(Object.isFrozen(attestation)).toBe(true);
    expect(Object.isFrozen(attestation.composition)).toBe(true);
    expect(Object.isFrozen(attestation.composition.model)).toBe(true);
    expect(Object.isFrozen(attestation.surface)).toBe(true);
    expect(isLiveOmegaExecutionCompositionAttestation(attestation)).toBe(true);
    const archive = parseOmegaExecutionCompositionAttestationJson(
      omegaExecutionCompositionAttestationToJson(attestation)
    );
    expect(archive).toEqual(attestation);
    expect(isLiveOmegaExecutionCompositionAttestation(archive)).toBe(false);
    expect(() =>
      assertLiveOmegaExecutionCompositionAttestation(archive)
    ).toThrow(/not a live process-issued observation/);
    expect(JSON.stringify(attestation)).not.toMatch(/alpha|benchmark|receipt/i);
  });

  it("fails closed when declared tools differ from the live dispatch or observed data carries secrets", () => {
    const controller = fixtureController();
    const base = {
      controller,
      agent: fixtureAgent(),
      executionId: "execution-2",
      surface: LOCAL_SURFACE,
      memoryContext: { mode: "in-memory" },
      societyDeclaration: { mode: "single-agent" },
      sandboxIdentity: { kind: "local" },
      rsi: { enabled: false, state: { mode: "disabled" } }
    } as const;

    expect(() => createCanonicalOmegaExecutionCompositionAttestation({
      ...base,
      mountedToolNames: [],
      modelRoute: { providerId: "fixture-model" }
    })).toThrow(/must exactly match/);
    expect(() => createCanonicalOmegaExecutionCompositionAttestation({
      ...base,
      mountedToolNames: ["fixture_read"],
      modelRoute: { apiKey: "must-not-enter-evidence" }
    })).toThrow(/secret-bearing key/);
  });

  describe("the arguments that a tool takes", () => {
    const seal = (inputSchema: JsonObject, more: Partial<ToolDefinition> = {}, route: JsonObject = {}) => {
      return createCanonicalOmegaExecutionCompositionAttestation({
        controller: fixtureController({ inputSchema, ...more }), agent: fixtureAgent(), mountedToolNames: ["fixture_read"], executionId: "names", surface: LOCAL_SURFACE,
        modelRoute: route, memoryContext: {}, societyDeclaration: {}, sandboxIdentity: {}, rsi: { enabled: false, state: {} }
      });
    };
    const NAMES = ["api_key", "apiKey", "access_token", "accessToken", "auth", "authorization", "credential", "secret", "password", "cookie", "header", "headers", "env", "environment", "PASSWORD"];
    const text = { type: "string" };
    const places: Record<string, (name: string) => JsonObject> = {
      "an argument": (name) => ({ type: "object", properties: { [name]: text }, required: [name] }),
      "one inside another": (name) => ({ properties: { call: { type: "object", properties: { [name]: { type: "object", additionalProperties: text } } } } }),
      "a list of objects": (name) => ({ properties: { calls: { type: "array", items: { properties: { [name]: text } } } } }),
      "a choice": (name) => ({ anyOf: [{ properties: { [name]: text } }, { oneOf: [{ allOf: [{ properties: { [name]: text } }] }] }] }),
      "a definition": (name) => ({ $defs: { [name]: text }, definitions: { [name]: { properties: { [name]: text } } } }),
      "what depends on it": (name) => ({ dependentRequired: { [name]: ["url"] }, dependentSchemas: { [name]: { required: ["url"] } }, dependencies: { [name]: ["url"] } }),
      "a pattern": (name) => ({ patternProperties: { [name]: text }, if: { properties: { [name]: { const: "on" } } }, then: { required: [name] } }),
      "an argument with ordinary values": (name) => ({ properties: { [name]: { description: `The ${name}`, default: "", enum: ["production", "eu-west-1a", "client_credentials_v2"], examples: ["YOUR_API_KEY", "<token>", "${API_KEY}", "session=abc123"] } } }),
      "arguments named as parts of a schema": (name) => ({ properties: { properties: { properties: { [name]: text } }, default: { properties: { [name]: text } }, enum: { properties: { [name]: text } } } }),
      "a mark of its own": (name) => ({ properties: { value: { ...text, [name]: true } } })
    };
    it.each(Object.keys(places))("may have any name: %s", (place) => {
      for (const name of NAMES) expect(() => seal(places[place]!(name)), name).not.toThrow();
    });

    it("may have the headers and settings that a connector names as a default", () => {
      expect(() => seal({ properties: {
        headers: { type: "object", default: { "Content-Type": "application/json", Accept: "application/vnd.github.v3+json", Authorization: "", "X-Api-Key": "YOUR_API_KEY" } },
        environment: { default: "production-us-east-1" }, env: { default: { NODE_ENV: "production", TOKEN: "${TOKEN}" } }
      } })).not.toThrow();
    });

    // Made up, and put together here so that no scanner takes them for real ones.
    const KEY = ["sk", "ant", "api03", "a1B2".repeat(24)].join("-");
    const UNKNOWN = "correct-horse-battery-9";
    it.each<[string, JsonObject]>([
      ["a default", { properties: { api_key: { default: KEY } } }],
      ["a const", { properties: { password: { const: KEY } } }],
      ["a header", { properties: { headers: { default: { Authorization: `Bearer ${KEY}` } } } }],
      ["a header with a name of its own", { properties: { headers: { default: { "X-Shop": [KEY] } } } }],
      ["deep inside", { properties: { a: { anyOf: [{ items: { properties: { headers: { properties: { other: { default: KEY } } } } } }] } } }],
      ["a value of another argument", { properties: { request: { default: { headers: { Authorization: KEY } } } } }]
    ])("may not bring a known key along that a call gets by itself: %s", (_, schema) => {
      expect(() => seal(schema)).toThrow(/^execution composition rejects secret-bearing key tool\.fixture_read\.inputSchema\.properties\./);
      try { seal(schema); } catch (error) { expect(String(error)).not.toContain("a1B2a1B2"); }
    });

    it.each<[string, JsonObject]>([
      ["a default of no known form", { properties: { password: { default: UNKNOWN }, credential: { default: "550e8400-e29b-41d4-a716-446655440000" } } }],
      ["a choice", { properties: { access_token: { enum: ["none", KEY] } } }],
      ["an example", { properties: { secret: { examples: [KEY], example: KEY } } }],
      ["a description", { properties: { password: { title: "Password", description: `Such as ${KEY}` } } }],
      ["a default below another name", { properties: { url: { default: KEY } } }],
      ["a part that no schema knows", { properties: { url: { ...text, secret: UNKNOWN } } }]
    ])("may hold what is not certain to be one: %s", (_, schema) => {
      expect(() => seal(schema)).not.toThrow();
    });

    it("and those of its result, which a connected tool brings along in its annotations", () => {
      const result = (outputSchema: JsonObject) => ({ annotations: { provenance: { kind: "mcp" as const }, metadata: { mcpName: "x", outputSchema } } });
      for (const place of Object.values(places)) for (const name of NAMES) expect(() => seal({}, result(place(name))), name).not.toThrow();
      expect(() => seal({}, result({ properties: { headers: { default: { Authorization: KEY } } } }))).toThrow(/annotations\.metadata\.outputSchema\.properties\.headers\.default\.Authorization \(below "headers"\)$/);
      expect(() => seal({}, { annotations: { metadata: { outputSchema: {}, headers: {} } } })).toThrow(/annotations\.metadata\.headers$/);
      const hints = (mcpAnnotations: JsonObject) => ({ annotations: { metadata: { mcpAnnotations } } });
      expect(() => seal({}, hints({ title: "x", headers: {}, password: "no" }))).not.toThrow();
      expect(() => seal({}, hints({ headers: { Authorization: KEY } }))).toThrow(/annotations\.metadata\.mcpAnnotations\.headers\.Authorization \(below "headers"\)$/);
      const of = (name: string) => seal({}, result({ properties: { [name]: text } })).composition.tools.inventoryHash;
      expect(of("headers")).not.toBe(of("env"));
    });

    it("are the only place where such a name passes", () => {
      expect(() => seal({}, {}, { headers: {} })).toThrow(/secret-bearing key modelRoute\.headers/);
      expect(() => seal({}, { annotations: { headers: {} } as unknown as NonNullable<ToolDefinition["annotations"]> })).toThrow(/secret-bearing key tool\.fixture_read\.annotations\.headers/);
    });

    it("still change the seal", () => {
      const of = (name: string) => seal({ properties: { [name]: text } }).composition.tools.inventoryHash;
      expect(of("headers")).not.toBe(of("env"));
      expect(of("headers")).toBe(of("headers"));
    });
  });

  it("rejects tampering and labels direct runtime bypasses without a parity composition", () => {
    const direct = createNonCanonicalOmegaExecutionCompositionAttestation({
      executionId: "execution-direct",
      surface: LOCAL_SURFACE,
      bypass: {
        kind: "direct-runtime",
        reason: "Fixture bypasses the canonical controller."
      }
    });

    expect(direct).toMatchObject({
      canonicality: "non-canonical",
      bypass: { kind: "direct-runtime" }
    });
    expect("composition" in direct).toBe(false);
    expect("compositionFingerprint" in direct).toBe(false);

    const tampered = {
      ...direct,
      bypass: { ...direct.bypass, reason: "changed after sealing" }
    };
    expect(() => assertOmegaExecutionCompositionAttestation(tampered)).toThrow(
      /attestation fingerprint mismatch/
    );
  });

  it("rejects malformed nested composition evidence before accepting its seal", () => {
    const controller = fixtureController();
    const attestation = createCanonicalOmegaExecutionCompositionAttestation({
      controller,
      agent: fixtureAgent(),
      mountedToolNames: ["fixture_read"],
      executionId: "execution-malformed",
      surface: LOCAL_SURFACE,
      modelRoute: { providerId: "fixture-model" },
      memoryContext: { mode: "in-memory" },
      societyDeclaration: { mode: "single-agent" },
      sandboxIdentity: { kind: "local" },
      rsi: { enabled: false, state: { mode: "disabled" } }
    });

    expect(() => assertOmegaExecutionCompositionAttestation({
      ...attestation,
      composition: null
    } as never)).toThrow(/plain object/);
  });
});
