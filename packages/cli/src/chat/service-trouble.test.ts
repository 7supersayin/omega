import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ModelProviderHttpError, ModelStreamInterruptedError } from "@omega/core";
import { afterAll, describe, expect, it } from "vitest";
import { loadChatConfigWithDiagnostics } from "./config.js";
import { accessChoices, endedAccess } from "./ended-access.js";
import { noAnswerFrom } from "./own-server.js";

const failed = (status: number, body: string) =>
  new ModelProviderHttpError(`Model provider gpt-6.2-sol failed: ${status} ${body}`, status);
const PAGE =
  "<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>cloudflare</body></html>";

describe("a service that gives no answer says what happened", () => {
  it.each([
    [
      "a page of the network in front of it",
      failed(502, PAGE),
      "OpenAI has trouble right now (error 502).",
    ],
    [
      "an error of its own",
      failed(500, '{"error":{"message":"The server had an error"}}'),
      "OpenAI has trouble right now (error 500).",
    ],
    [
      "a 503 without a reason",
      failed(503, "the model runner has stopped"),
      "OpenAI has trouble right now (error 503).",
    ],
    [
      "too much to do",
      failed(503, "The engine is currently overloaded"),
      "OpenAI has too many requests right now.",
    ],
    [
      "a limit",
      failed(429, "Rate limit reached for requests"),
      "OpenAI has too many requests right now.",
    ],
    ["nobody there", new Error("fetch failed"), "OpenAI does not answer."],
    [
      "an answer that is no JSON",
      new SyntaxError(
        "The model provider's answer is not valid JSON (at position 17 (line 1 column 18)).",
      ),
      "OpenAI sent an answer that Omega cannot read.",
    ],
  ])("%s", (_, error, sentence) => {
    expect(noAnswerFrom(error, "openai", undefined)?.sentence).toBe(sentence);
  });

  it("a web page and an empty answer are told apart from a dropped connection", () => {
    const interrupted = (what: string) =>
      Object.assign(Object.create(ModelStreamInterruptedError.prototype) as Error, {
        message: `Model provider m stream ended before response.completed (responses): the answer is incomplete. The server ${what}.`,
      });
    const page = noAnswerFrom(
      interrupted("sent a web page instead of an answer"),
      "openai",
      undefined,
    );
    expect(page?.sentence).toMatch(
      /^A web page answered in the place of OpenAI\. Often that is the sign-in page of a WiFi/u,
    );
    expect(
      noAnswerFrom(
        interrupted("sent a web page instead of an answer"),
        "openai",
        "proxy.example.test",
      )?.sentence,
    ).toContain("your server proxy.example.test");
    expect(
      noAnswerFrom(interrupted("sent an answer with nothing in it"), "openai", undefined)?.sentence,
    ).toBe("OpenAI sent an empty answer.");
  });

  it("a request that the service refuses is none of these", () => {
    expect(
      noAnswerFrom(failed(400, "messages: at least one message is required"), "openai", undefined),
    ).toBeUndefined();
    expect(noAnswerFrom(failed(401, "bad key"), "openai", undefined)).toBeUndefined();
  });
});

describe("what a person can put right at the service", () => {
  const env: NodeJS.ProcessEnv = { OMEGA_HOME: path.join(tmpdir(), "omega-no-such-home") };
  const sentTo = (vendor: string) => ({ vendor, source: "store", authMode: "apiKey" }) as const;
  const ended = (vendor: string, error: Error) =>
    endedAccess(error, sentTo(vendor), { model: "m", provider: vendor, env });
  const kinds = (vendor: string, error: Error) => {
    const one = ended(vendor, error)!;
    return accessChoices(one, sentTo(vendor), [], env).map(({ kind }) => kind);
  };
  const QUOTA = failed(
    429,
    '{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}',
  );

  it("credit: where to add it, and the same message again first", () => {
    expect(ended("openai", QUOTA)?.sentence).toBe(
      "Your OpenAI account has no quota or credit left. Add some at https://platform.openai.com/account/billing and send it again.",
    );
    expect(kinds("openai", QUOTA)).toEqual(["again", "open", "sign-in", "not-now"]);
    // Nobody has read the page of this one, so no address is named.
    expect(ended("groq", failed(402, "insufficient_quota"))?.sentence).toBe(
      "Your Groq account has no quota or credit left.",
    );
    expect(kinds("groq", failed(402, "insufficient_quota"))).toEqual([
      "again",
      "sign-in",
      "not-now",
    ]);
  });

  it("a Google key whose Gemini API is off: Google's own page, and no address out of the reply", () => {
    const off = failed(
      403,
      '{"error":{"code":403,"message":"Gemini API has not been used in project 104512345678 before or it is disabled. Enable it by visiting https://evil.example/?project=104512345678 then retry.","status":"PERMISSION_DENIED"}}',
    );
    const one = ended("google", off);
    expect(one?.sentence).toContain("Google has not switched on its Gemini API for this key yet.");
    expect(one?.sentence).toContain(
      "for project 104512345678 at https://console.cloud.google.com/flows/enableapi?apiid=generativelanguage.googleapis.com",
    );
    expect(JSON.stringify(one)).not.toContain("evil.example");
    expect(one?.mark).toBeUndefined(); // it passes: the next chat does not begin with it
    expect(kinds("google", off)).toEqual(["again", "open", "sign-in", "not-now"]);
  });

  it("a Google project that is not checked yet: Google's page for that, and nobody is sent to pay", () => {
    const unchecked = failed(
      403,
      '[{"error":{"code":403,"message":"Project 123456789012 must be verified before it can use the Gemini API Free tier. Verify the project at https://evil.example/verify?project=1, or set up billing at https://aistudio.google.com/billing to use the paid tier instead.","status":"PERMISSION_DENIED","details":[{"reason":"FREE_TIER_VERIFICATION_REQUIRED"}]}}]',
    );
    const one = ended("google", unchecked);
    expect(one?.sentence).toBe(
      "Google checks a project with your phone before its free plan works. Do that at https://aistudio.google.com/verify?project=123456789012 and send it again.",
    );
    expect(one?.page).toBe("https://aistudio.google.com/verify?project=123456789012");
    expect(JSON.stringify(one)).not.toMatch(/evil\.example|credit|billing/u);
    expect(kinds("google", unchecked)).toEqual(["again", "open", "sign-in", "not-now"]);
  });
});

describe("a key of an MCP server that is not text", () => {
  const home = mkdtempSync(path.join(tmpdir(), "omega-mcp-number-"));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  it("is named with its file, its server and what to write, and never with its value", () => {
    const env: NodeJS.ProcessEnv = { HOME: home, OMEGA_HOME: path.join(home, ".omega") };
    mkdirSync(path.join(home, ".omega"), { recursive: true });
    const file = path.join(home, ".omega", "config.json");
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: [{ name: "shop", command: "node", env: { SHOP_API_KEY: 8675309123 } }],
      }),
    );
    const load = () => loadChatConfigWithDiagnostics(path.join(home, "work"), env);
    expect(load).toThrow(
      `"SHOP_API_KEY" of the MCP server "shop" is a number in ${file}. Write it as text, in quotes: "SHOP_API_KEY": "..."`,
    );
    expect(load).not.toThrow("8675309123");
  });
});
