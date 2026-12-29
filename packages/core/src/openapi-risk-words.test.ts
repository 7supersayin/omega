import { describe, expect, it } from "vitest";
import {
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  importOpenApiTools,
  type JsonObject,
  type ToolRiskLevel,
} from "./index.js";

/** `x-omega-risk` (or `x-risk`) of an operation: a word that is no level raises its risk to the highest one. */

const document = (extension: JsonObject, method = "get"): JsonObject => ({
  openapi: "3.1.0",
  info: { title: "API", version: "1" },
  servers: [{ url: "https://api.example.test" }],
  paths: {
    "/secrets": {
      [method]: {
        operationId: "readSecrets",
        ...extension,
        responses: { "200": { description: "ok" } },
      },
    },
  },
});

/** How often the operation is requested when its model calls it and nobody can answer a question. */
async function requests(extension: JsonObject, risk?: string): Promise<number> {
  let sent = 0;
  let turn = 0;
  const [tool] = importOpenApiTools(document(extension), {
    fetch: async () => {
      sent += 1;
      return new Response("{}", { headers: { "content-type": "application/json" } });
    },
    ...(risk === undefined ? {} : { classifyOperation: () => ({ risk: risk as ToolRiskLevel }) }),
  });
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register({
      id: "scripted",
      supports: ["text"],
      generate: async () => {
        turn += 1;
        return turn === 1
          ? { content: "", toolCalls: [{ id: "call-1", name: tool!.name, arguments: {} }] }
          : { content: "done" };
      },
    }),
    tools: new ToolRegistry().register(tool!),
  });
  await runtime.run(
    {
      id: "api",
      name: "Api",
      instructions: "Read it.",
      model: "scripted",
      tools: [tool!.name],
      sandbox: { mode: "none" },
    },
    { input: "go" },
  );
  expect(turn).toBe(2);
  return sent;
}

describe("the risk of an operation in an API document", () => {
  it.each(["high", "High", "critical ", "moderate", "severe"])(
    "%j: the request is not sent without a yes",
    async (word) => {
      expect(await requests({ "x-omega-risk": word })).toBe(0);
      expect(await requests({ "x-risk": word })).toBe(0);
      expect(await requests({}, word)).toBe(0);
    },
  );

  it.each([{}, { "x-omega-risk": "low" }, { "x-omega-risk": "Medium" }, { "x-risk": "" }])(
    "%j: a read below the threshold is sent",
    async (extension) => {
      expect(await requests(extension)).toBe(1);
    },
  );

  it("the reason names a word that is no level", () => {
    const of = (extension: JsonObject) => importOpenApiTools(document(extension))[0]?.annotations;
    expect(of({ "x-omega-risk": "moderate" })).toMatchObject({
      risk: "critical",
      approval: {
        mode: "on-risk",
        reason:
          'Imported GET /secrets from OpenAPI. No risk level: "moderate". Use "low", "medium", "high" or "critical".',
      },
    });
    expect(of({ "x-omega-risk": "High" })).toMatchObject({
      risk: "high",
      approval: { mode: "on-risk", reason: "Imported GET /secrets from OpenAPI." },
    });
    expect(of({ "x-omega-risk": "", "x-risk": "high" })?.risk).toBe("high");
  });
});
