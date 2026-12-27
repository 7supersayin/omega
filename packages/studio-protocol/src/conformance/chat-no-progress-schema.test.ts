import { expect, it } from "vitest";
import { studioOpenApiDocument } from "./openapi.js";

it("the chat agent message may say why its agent was stopped", () => {
  type Schema = { properties?: Record<string, unknown>; required?: string[]; anyOf?: Schema[] };
  const { schemas } = (
    studioOpenApiDocument() as { components: { schemas: Record<string, Schema> } }
  ).components;
  const reply = schemas.StudioChatMessage!.anyOf!.find(
    (schema) => schema.properties?.toolCalls !== undefined,
  )!;
  expect(reply.properties).toHaveProperty(
    "noProgress",
    expect.objectContaining({ type: "string" }),
  );
  expect(reply.required).not.toContain("noProgress");
});
