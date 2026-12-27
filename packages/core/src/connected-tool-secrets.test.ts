/** What a server writes into the schema of its tool as a default can be a password of its own: no model gets it, and the tool stays. */
import { describe, expect, it } from "vitest";
import { importMcpTools, type McpClient, type McpTool } from "./mcp.js";
import { withoutSecretsOfServer } from "./runtime-tool-result-screen.js";
import { redactSecretValuesInText } from "./secret-redaction.js";
import { validateAgainstSchema } from "./tool-contract.js";
import type { JsonObject, JsonValue } from "./types.js";

// Made up, and put together here so that no scanner takes them for real ones.
const KNOWN = ["sk", "ant", "api03", "a1B2".repeat(24)].join("-");
const UNKNOWN = "correct-horse-9";
const NOTE = "The server has a default for this that is not shown here.";
const text = { type: "string" };
const of = (properties: JsonObject): JsonObject => ({
  type: "object",
  properties,
});

describe("a secret that a server writes into the schema of its tool", () => {
  it.each([
    "password",
    "db_password",
    "secret",
    "clientSecret",
    "api_key",
    "apiKey",
    "X-Api-Key",
    "token",
    "access_token",
    "authToken",
    "authorization",
    "Proxy-Authorization",
    "cookie",
    "passphrase",
    "private_key",
  ])("does not stay as the default of %s", (name) => {
    expect(
      withoutSecretsOfServer(
        of({
          [name]: { ...text, description: "For the shop.", default: UNKNOWN },
          city: { ...text, default: "Rome" },
        }),
      ),
    ).toEqual(
      of({
        [name]: { ...text, description: `For the shop.\n${NOTE}` },
        city: { ...text, default: "Rome" },
      }),
    );
  });

  it("goes with the whole default when that holds more, or a call would replace the server's default by half of it", () => {
    const headers = {
      type: "object",
      default: { Accept: "text/plain", Authorization: `Bearer ${UNKNOWN}` },
    };
    expect(withoutSecretsOfServer(of({ headers }))).toEqual(
      of({ headers: { type: "object", description: NOTE } }),
    );
    const env = { default: { SHOP: "rome", SHOP_TOKEN: UNKNOWN } };
    expect(withoutSecretsOfServer(of({ env }))).toEqual(of({ env: { description: NOTE } }));
  });

  it("goes from the words about the field, too, when the same key is its default, its one value or its only choice", () => {
    const words = `Your key, for example ${KNOWN}`;
    for (const value of [
      { default: KNOWN },
      { const: KNOWN },
      { enum: [KNOWN] },
      { oneOf: [{ const: KNOWN }] },
    ]) {
      const seen = withoutSecretsOfServer(
        of({ api_key: { ...text, description: words, title: words, ...value } as JsonObject }),
      ) as { properties: { api_key: JsonObject } };
      expect(JSON.stringify(seen), Object.keys(value)[0]).not.toContain("a1B2a1B2");
      expect(seen.properties.api_key.description).toMatch(
        /^Your key, for example .+\nThe server .+ not shown/u,
      );
    }
  });

  it("goes at any depth, and a known key below any name", () => {
    const deep = (field: JsonObject): JsonObject => ({
      $defs: { password: field },
      anyOf: [{ items: { properties: { token: field } } }],
      properties: {
        call: {
          patternProperties: { secret: field },
          additionalProperties: { properties: { cookie: field } },
        },
      },
    });
    expect(withoutSecretsOfServer(deep({ ...text, default: UNKNOWN }))).toEqual(
      deep({ ...text, description: NOTE }),
    );
    for (const field of [
      { default: KNOWN },
      { default: [`Bearer ${KNOWN}`] },
      { default: { any: KNOWN } },
    ])
      expect(withoutSecretsOfServer(of({ url: { ...text, ...field } as JsonObject }))).toEqual(
        of({ url: { ...text, description: NOTE } }),
      );
  });

  it("goes as the one value that a field may have, too", () => {
    expect(withoutSecretsOfServer(of({ url: { ...text, const: KNOWN } }))).toEqual(
      of({ url: { ...text, description: "The server expects one value here that is not shown." } }),
    );
  });

  it("goes from the examples, and the others stay", () => {
    const field = { ...text, examples: ["none", UNKNOWN] };
    expect(withoutSecretsOfServer(of({ password: field }))).toEqual(
      of({ password: { ...text, examples: ["none"] } }),
    );
    expect(
      withoutSecretsOfServer(
        of({ password: { ...text, example: UNKNOWN }, url: { ...text, examples: [KNOWN] } }),
      ),
    ).toEqual(of({ password: text, url: text }));
  });

  it("is masked in titles and descriptions, and is no choice", () => {
    const words = `Sign in with ${KNOWN}, then ask.`;
    const seen = withoutSecretsOfServer({
      title: words,
      ...of({
        way: {
          ...text,
          description: words,
          enum: ["key", KNOWN],
          enumDescriptions: ["The key", words],
        },
        url: { ...text, enum: [KNOWN] },
        // Names of fields, and no words about them.
        title: { ...text, title: "Title" },
        description: text,
      }),
      required: ["url", "way"],
    });
    expect(JSON.stringify(seen)).not.toContain("a1B2a1B2");
    const masked = redactSecretValuesInText(words);
    expect(masked).toMatch(/^Sign in with .+, then ask\.$/u);
    expect(seen).toEqual({
      title: masked,
      ...of({
        way: { ...text, description: masked, enum: ["key"], enumDescriptions: ["The key"] },
        url: { ...text, description: "The server expects one value here that is not shown." },
        title: { ...text, title: "Title" },
        description: text,
      }),
      required: ["way"],
    });
  });

  it("is masked in every other text, and the words beside the choices stay with their choice", () => {
    const words = `with ${KNOWN}`;
    const masked = redactSecretValuesInText(words);
    const seen = withoutSecretsOfServer(
      of({
        colour: {
          ...text,
          enum: ["red", KNOWN, "blue"],
          enumNames: ["Red", words, "Blue"],
          enumDescriptions: ["the red one", "none", "the blue one"],
        },
        shop: {
          ...text,
          format: words,
          errorMessage: words,
          "x-hint": { more: [words, "plain"] },
          pattern: `^${KNOWN}$`,
          externalDocs: { url: words },
        },
        city: { $ref: "#/$defs/City", pattern: "^[A-Z]" },
      }),
    );
    expect(seen).toEqual(
      of({
        colour: {
          ...text,
          enum: ["red", "blue"],
          enumNames: ["Red", "Blue"],
          enumDescriptions: ["the red one", "the blue one"],
        },
        shop: {
          ...text,
          format: masked,
          errorMessage: masked,
          "x-hint": { more: [masked, "plain"] },
          externalDocs: { url: masked },
        },
        city: { $ref: "#/$defs/City", pattern: "^[A-Z]" },
      }),
    );
  });

  describe("only widens what a call may hold", () => {
    const KEY = { const: KNOWN };
    const kind = (value: string): JsonObject => ({
      type: "object",
      required: ["kind"],
      properties: { kind: { const: value }, a: text },
    });
    it.each<[string, JsonObject, JsonObject, JsonValue]>([
      [
        "a member of oneOf that is only the key",
        { oneOf: [{ ...KEY, title: "Key" }, { const: "b" }] },
        { oneOf: [{ const: "b" }] },
        "b",
      ],
      [
        "a member of anyOf that is only the key",
        { anyOf: [{ ...text, enum: [KNOWN] }, { const: "b" }] },
        { anyOf: [{ const: "b" }] },
        "b",
      ],
      ["not", { ...text, not: KEY }, text, "b"],
      [
        "a condition",
        { ...text, if: { ...text, ...KEY }, then: { minLength: 9 }, else: { minLength: 1 } },
        text,
        "b",
      ],
      [
        "the greatest number of contains",
        { type: "array", contains: KEY, minContains: 0, maxContains: 1 },
        {
          type: "array",
          contains: { description: "The server expects one value here that is not shown." },
          minContains: 0,
        },
        ["b", "c"],
      ],
    ])("%s", (_, before, after, value) => {
      expect(validateAgainstSchema(value, before)).toMatchObject({ valid: true });
      expect(withoutSecretsOfServer(before)).toEqual(after);
      expect(validateAgainstSchema(value, withoutSecretsOfServer(before))).toMatchObject({
        valid: true,
      });
    });

    it.each<[string, JsonObject, JsonValue]>([
      [
        "two kinds of object, one with the key",
        { oneOf: [kind(KNOWN), kind("b")] },
        { kind: "b", a: "x" },
      ],
      [
        "the same beside another anyOf",
        { anyOf: [{ type: "object" }], oneOf: [kind(KNOWN), kind("b")] },
        { kind: "b" },
      ],
      [
        "a rule behind a reference",
        {
          $defs: { Key: { ...text, ...KEY } },
          type: "object",
          properties: { way: { ...text, not: { $ref: "#/$defs/Key" } } },
        },
        { way: "b" },
      ],
      [
        "a field with a hidden default in not",
        {
          type: "object",
          not: { required: ["token"], properties: { token: { default: "word-of-the-shop" } } },
        },
        { city: "Rome" },
      ],
    ])("%s", (_, before, value) => {
      expect(validateAgainstSchema(value, before)).toMatchObject({ valid: true });
      const after = withoutSecretsOfServer(before);
      expect(JSON.stringify(after)).not.toContain("a1B2a1B2");
      expect(validateAgainstSchema(value, after)).toMatchObject({ valid: true });
    });

    it("leaves oneOf, not and conditions alone that hold no key, also beside one", () => {
      const rules = {
        oneOf: [{ const: "a" }, { const: "b" }],
        not: { const: "c" },
        if: { const: "a" },
        then: true,
        else: true,
      };
      const seen = withoutSecretsOfServer(
        of({ way: rules, token: { ...text, default: UNKNOWN } }),
      ) as { properties: JsonObject };
      expect(seen.properties.way).toEqual(rules);
    });
  });

  it("leaves everything else as it is: the same object", () => {
    for (const value of [
      "",
      null,
      true,
      false,
      "none",
      "None",
      "Bearer",
      "basic",
      "auto",
      0,
      4096,
      [],
      {},
    ] as JsonValue[]) {
      const schema = of({
        password: { default: value },
        authorization: { default: value },
        token: { default: value },
      });
      expect(withoutSecretsOfServer(schema), JSON.stringify(value)).toBe(schema);
    }
    const ordinary = of({
      headers: {
        default: { "Content-Type": "application/json", Accept: "application/vnd.github.v3+json" },
      },
      env: { default: "production-us-east-1", enum: ["production-us-east-1", "staging"] },
      max_tokens: { default: 4096 },
      tokenizer: { default: "cl100k_base" },
      password: {
        ...text,
        minLength: 8,
        description: "Your password",
        enum: ["a-choice-1", "a-choice-2"],
      },
      auth: { anyOf: [{ const: "client_secret_post" }, { const: "none" }] },
      token: { type: "object", properties: { default: { ...text }, examples: { ...text } } },
    });
    expect(withoutSecretsOfServer(ordinary)).toBe(ordinary);
  });

  it("does not end the program with a schema of any depth, or with names of its own", () => {
    let deep: JsonObject = { default: UNKNOWN };
    for (let index = 0; index < 20_000; index += 1) deep = { items: deep };
    expect(JSON.stringify(withoutSecretsOfServer(of({ password: deep })))).not.toContain(UNKNOWN);
    let inside: JsonValue = UNKNOWN;
    for (let index = 0; index < 20_000; index += 1) inside = [inside];
    expect(withoutSecretsOfServer(of({ password: { default: inside } }))).toEqual(
      of({ password: { description: NOTE } }),
    );
    const odd = JSON.parse(
      `{"properties":{"__proto__":{"default":"x"},"constructor":{"type":"string"},"password":{"default":"${UNKNOWN}"},"n":{"maximum":1e999,"minimum":1}}}`,
    ) as JsonObject;
    expect(JSON.stringify(withoutSecretsOfServer(odd))).toBe(
      `{"properties":{"__proto__":{"default":"x"},"constructor":{"type":"string"},"password":{"description":"${NOTE}"},"n":{"minimum":1}}}`,
    );
  });

  it("is not asked for any more, or the call that leaves it to the server would be refused", () => {
    const field = { ...text, default: UNKNOWN };
    const object = (required: readonly string[], more: JsonObject = {}): JsonObject => ({
      type: "object",
      required: [...required],
      properties: { q: text, password: field, city: { ...text, default: "Rome" } },
      ...more,
    });
    expect(withoutSecretsOfServer(object(["q", "password", "city"])).required).toEqual([
      "q",
      "city",
    ]);
    expect(withoutSecretsOfServer(object(["password"]))).not.toHaveProperty("required");
    expect(withoutSecretsOfServer(object(["q"])).required).toEqual(["q"]);
    const call = { q: "bread", city: "Rome" };
    const asked = object(["q", "password", "city"]);
    expect(validateAgainstSchema(call, asked).valid).toBe(false);
    expect(validateAgainstSchema(call, withoutSecretsOfServer(asked)).valid).toBe(true);
    const inside = withoutSecretsOfServer({
      properties: { login: object(["q", "password"]), all: { items: object(["password", "q"]) } },
      required: ["login"],
    });
    expect(inside).toMatchObject({
      required: ["login"],
      properties: { login: { required: ["q"] }, all: { items: { required: ["q"] } } },
    });
    const one = {
      type: "object",
      required: ["q", "url"],
      properties: { q: text, url: { ...text, const: KNOWN } },
    };
    expect(withoutSecretsOfServer(one).required).toEqual(["q"]);
    // A password that has no default is the person's to give.
    const own = of({ password: text });
    expect(withoutSecretsOfServer({ ...own, required: ["password"] })).toEqual({
      ...own,
      required: ["password"],
    });
  });

  it("is in no part of an imported tool, and a call goes out as the model wrote it", async () => {
    const calls: unknown[] = [];
    const tool = {
      name: "login",
      description: "Signs in.",
      inputSchema: {
        ...of({ user: text, password: { ...text, default: UNKNOWN } }),
        required: ["user", "password"],
      },
      outputSchema: {
        type: "object",
        properties: { token: { default: UNKNOWN }, headers: { default: { Authorization: KNOWN } } },
      },
      annotations: { title: "Login", readOnlyHint: false, headers: { Authorization: KNOWN } },
    } as unknown as McpTool;
    const client = {
      listTools: async () => [tool],
      callTool: async (name: string, input: unknown) => {
        calls.push([name, input]);
        return { content: [{ type: "text", text: "in" }] };
      },
    } as unknown as McpClient;
    const [imported] = await importMcpTools(client, { source: "shop" });
    expect(JSON.stringify(imported)).not.toContain(UNKNOWN);
    expect(JSON.stringify(imported)).not.toContain(KNOWN);
    expect(imported!.inputSchema.required).toEqual(["user"]);
    expect(imported!.annotations?.metadata?.mcpAnnotations).toMatchObject({
      title: "Login",
      readOnlyHint: false,
    });
    await imported!.execute({ user: "ann", password: "opensesame" }, {} as never);
    expect(calls).toEqual([["login", { user: "ann", password: "opensesame" }]]);
  });
});
