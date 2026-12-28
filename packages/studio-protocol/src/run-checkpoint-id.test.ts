import { describe, expect, it } from "vitest";
import { parseStudioEntryRunRequest } from "./thread.js";
import { STUDIO_COMPONENT_SCHEMAS } from "./conformance/components.js";
import { validateStudioJsonSchema } from "./conformance/json-schema.js";

describe("checkpointId on a thread run request", () => {
  it("accepts 1 to 200 characters (code points; whitespace counts as a character), in the parser and the OpenAPI schema alike", () => {
    for (const checkpointId of ["c", "x".repeat(200), "  ", "\u{1F600}".repeat(200)]) {
      const request = { input: "next", checkpointId };
      expect(parseStudioEntryRunRequest(request)).toEqual(request);
      expect(validateStudioJsonSchema({ $ref: "#/components/schemas/StudioEntryRunRequest" }, request, { components: { schemas: STUDIO_COMPONENT_SCHEMAS } })).toEqual([]);
    }
  });

  it.each([[""], ["x".repeat(201)], ["\u{1F600}".repeat(201)], [null], [1], [{}]])("refuses checkpointId %j", (checkpointId) => {
    expect(() => parseStudioEntryRunRequest({ input: "next", checkpointId })).toThrow("checkpointId must be 1 to 200 characters");
  });
});

describe("a key a run request does not take", () => {
  const refusal = (body: object, options = {}): string => {
    try {
      parseStudioEntryRunRequest({ input: "hi", ...body }, options);
    } catch (error) {
      return (error as Error).message;
    }
    return "taken";
  };

  it("is named, and for entryId the answer also names entry", () => {
    expect(refusal({ entryId: "greet" })).toBe("run request has no field entryId; did you mean entry?");
    expect(refusal({ entry: "greet" })).toBe("taken");
  });

  it("gets the words it always got when it is another one", () => {
    for (const key of ["bogus", "entryID", "streamMode"]) expect(refusal({ [key]: "x" })).toBe(`run request has no field ${key}`);
    expect(refusal({ streamMode: ["values"] }, { streamFields: "stream" })).toMatch(/^run request has no field streamMode: a run stream reads its modes from its query /u);
  });
});
