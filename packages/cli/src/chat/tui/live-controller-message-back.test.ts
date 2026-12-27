/** A message that failed before an answer began comes back into the box, once, whatever the reason. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLiveTuiController } from "./live-controller.js";
import type { TuiAccessQuestion, TuiEventHandlers, TuiStatus } from "./types.js";

let home: string;
const open: { shutdown?: () => Promise<unknown>; stop: () => void }[] = [];
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-message-back-"));
});
afterEach(async () => {
  for (const live of open.splice(0)) await (live.shutdown?.() ?? Promise.resolve(live.stop()));
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

const noNetwork = (): never => {
  throw Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.openai.com"), { code: "ENOTFOUND" }),
  });
};
const refuses = (status: number, code: string, message: string) => (): Response =>
  Response.json({ error: { message, type: code, code } }, { status });
const answered = (): Response => {
  const usage = { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 };
  const chunk = (delta: object, finish_reason: string | null) =>
    `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }], usage })}\n\n`;
  return new Response(
    `${chunk({ role: "assistant", content: "Here it is." }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
};
/** One step: the files of the folder. */
const listsFiles = (): Response => {
  const call = { index: 0, id: "call_1", type: "function", function: { name: "file_list", arguments: "{}" } };
  const chunk = (delta: object, finish_reason: string | null) =>
    `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  return new Response(
    `${chunk({ role: "assistant", tool_calls: [call] }, null)}${chunk({}, "tool_calls")}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
};
/** The first words of an answer, and then the line breaks. */
const breaksOff = (): Response => {
  const chunk = {
    id: "x",
    object: "chat.completion.chunk",
    choices: [
      { index: 0, delta: { role: "assistant", content: "The answer is" }, finish_reason: null },
    ],
  };
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) controller.error(new TypeError("terminated"));
      else controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
      sent = true;
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
};

async function chat(
  answer: () => Response,
  hasBox = true,
  backend: readonly string[] = ["openrouter", "openai/gpt-4o"],
) {
  const asked: string[] = [];
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (init?.method !== "POST" || !/\/(?:chat\/completions|responses|messages)$/u.test(url))
      return new Response("{}", { status: 404 });
    asked.push(String(init.body));
    return answer();
  }) as typeof fetch;
  vi.stubGlobal("fetch", stub);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    OMEGA_HOME: home,
    CODEX_HOME: path.join(home, "codex-empty"),
    OMEGA_TELEMETRY: "0",
    OMEGA_MODELS_DEV_REFRESH: "0",
    [`${backend[0]!.toUpperCase()}_API_KEY`]: "fixture-key",
  };
  const live = createLiveTuiController({
    io: { memory: new InMemoryMemoryStore(), workspace: home, env, fetch: stub },
    args: [
      "--backend",
      backend[0]!,
      "--model",
      backend[1]!,
      "--no-society-auto",
      "--max-retries",
      "0",
    ],
    workspaceRoot: home,
  });
  open.push(live);
  const messages: string[] = [];
  const returned: string[] = [];
  const statuses: TuiStatus[] = [];
  let hasQuestion = false;
  let isAsked = false;
  const questions: TuiAccessQuestion[] = [];
  /** Every form of the row about a trouble: what it is drawn from, and how many keys it names. */
  const troubles: { readonly drawn: string; readonly keys: number }[] = [];
  const handlers: TuiEventHandlers = {
    onMessage: ({ id, text, verboseOnly, failed, trouble }) => {
      if (verboseOnly !== true) messages.push(text);
      if (trouble !== undefined) troubles.push({ drawn: JSON.stringify([id, text, failed]), keys: trouble.keys.length });
    },
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: (status) => statuses.push(status as TuiStatus),
    onApproval: (request) => live.resolveApproval(request.id, "deny"),
    onModelOptions: () => {},
    onAccessQuestion: (question) => {
      if (question !== undefined) {
        hasQuestion = true;
        questions.push(question);
      }
      isAsked = question !== undefined;
    },
    ...(hasBox ? { onTextReturned: (text) => returned.push(text) } : {}),
    onExit: () => {},
  };
  await live.start(handlers);
  live.setWorkflowMode?.("direct");
  const settled = (): number => statuses.filter((status) => status.settledTurn === true).length;
  /** "Not now" on the question how to go on, once it is there. */
  const notNow = async (): Promise<void> => {
    await vi.waitFor(() => expect(isAsked).toBe(true), wait);
    live.dismissAccessQuestion?.();
  };
  return { live, asked, messages, returned, settled, notNow, questions, troubles, hasQuestion: () => hasQuestion };
}
const wait = { timeout: 30_000 };
const BACK = "Your message is back in the box.";

describe("a message that failed", () => {
  it.each([
    ["openai", refuses(401, "invalid_api_key", "Incorrect API key provided: fixture-key")],
    ["openai", refuses(429, "insufficient_quota", "You exceeded your current quota")],
    ["openai", refuses(429, "rate_limit_exceeded", "Rate limit reached for gpt-4o")],
    ["groq", noNetwork],
  ])(
    "at a named company: %s",
    async (vendor, answer) => {
      const { live, returned, settled, hasQuestion } = await chat(answer, true, [
        vendor,
        vendor === "groq" ? "openai/gpt-oss-120b" : "gpt-4o",
      ]);
      live.submit("message one");
      await vi.waitFor(() => expect(settled() > 0 || hasQuestion()).toBe(true), wait);
      if (hasQuestion()) live.dismissAccessQuestion?.();
      await vi.waitFor(() => expect(returned).toEqual(["message one"]), wait);
    },
    90_000,
  );

  it.each([
    ["no network", noNetwork],
    ["a limit", refuses(429, "rate_limit_exceeded", "Rate limit reached for requests")],
    ["an error of the provider", refuses(500, "server_error", "The server had an error")],
    [
      "a request it does not take",
      refuses(400, "invalid_request_error", "This model is not available"),
    ],
    ["a key it does not take", refuses(401, "invalid_api_key", "Incorrect API key provided")],
    ["an empty account", refuses(402, "insufficient_quota", "Insufficient credits")],
  ])(
    "%s: it is in the box again, or waits behind a question",
    async (_why, answer) => {
      const { live, messages, returned, settled, hasQuestion } = await chat(answer);
      live.submit("message one");
      await vi.waitFor(() => expect(settled() > 0 || hasQuestion()).toBe(true), wait);
      if (hasQuestion()) live.dismissAccessQuestion?.();
      await vi.waitFor(() => expect(returned).toEqual(["message one"]), wait);
      const said = messages.join("\n");
      expect(said).toMatch(/Your message is (?:back in the box|kept)\./u);
      expect(said.split(BACK).length - 1).toBeLessThan(2);
    },
    90_000,
  );

  it("three in a row come back once each, and an answer in between gives nothing back", async () => {
    let answer: () => Response = noNetwork;
    const { live, returned, settled, notNow } = await chat(() => answer());
    for (const [at, text] of ["message one", "message two", "message three"].entries()) {
      live.submit(text);
      await notNow();
      await vi.waitFor(() => expect(returned).toHaveLength(at + 1), wait);
    }
    expect(returned).toEqual(["message one", "message two", "message three"]);
    answer = answered;
    live.submit("message four");
    await vi.waitFor(() => expect(settled()).toBe(1), wait); // a message that waits behind the question is not over
    expect(returned).toHaveLength(3);
  }, 90_000);

  it("not when an answer had begun: that one is in the chat", async () => {
    const { live, messages, returned, settled } = await chat(breaksOff);
    live.submit("message one");
    await vi.waitFor(() => expect(settled()).toBeGreaterThan(0), wait);
    expect(returned).toEqual([]);
    expect(messages.join("\n")).not.toContain(BACK);
  }, 90_000);

  it("where there is no box nothing is promised", async () => {
    const { live, messages, settled } = await chat(noNetwork, false);
    live.submit("message one");
    await vi.waitFor(() => expect(settled()).toBeGreaterThan(0), wait);
    expect(messages.join("\n")).toMatch(/failed/iu);
    expect(messages.join("\n")).not.toContain(BACK);
  }, 90_000);

  it("of a command the command comes back, not the text it made", async () => {
    const { live, returned, notNow } = await chat(noNetwork);
    live.submit("message one");
    await notNow();
    await vi.waitFor(() => expect(returned).toEqual(["message one"]), wait);
    live.dispatchSlash?.("/retry");
    await notNow();
    await vi.waitFor(() => expect(returned).toEqual(["message one", "/retry"]), wait);
    live.submit("message one"); // the same words, typed this time
    await notNow();
    await vi.waitFor(
      () => expect(returned).toEqual(["message one", "/retry", "message one"]),
      wait,
    );
  }, 90_000);
});

describe("a job that broke off after a step", () => {
  const trouble = refuses(502, "server_error", "Bad gateway");
  const noCredit = refuses(402, "402", "Insufficient credits. Add more using https://openrouter.ai/settings/credits");

  it.each([
    [trouble, "Wait and go on", "OpenRouter has trouble right now (error 502). What was done so far is kept.", true],
    [noCredit, "I added credit: go on", "https://openrouter.ai/settings/credits and go on. What was done so far is kept.", undefined],
  ] as const)(
    "goes on from there with one key, and nothing is asked or done a second time",
    async (fails, words, says, byItself) => {
      const answers = [listsFiles, fails, fails, answered];
      const { live, asked, messages, returned, questions } = await chat(() => (answers.shift() ?? answered)());
      live.submit("which files are here");
      await vi.waitFor(() => expect(questions).toHaveLength(1), wait);
      expect(questions[0]!.choices[0]).toMatchObject({ kind: "again", label: words, ...(byItself === true ? { byItself } : {}) });
      expect(messages.join("\n")).toContain(says);
      expect(messages.join("\n")).not.toContain("Message failed.");
      live.repeatAfterAccessQuestion?.();
      await vi.waitFor(() => expect(questions).toHaveLength(2), wait);
      expect(questions[1]!.choices[0]).not.toHaveProperty("byItself"); // by itself it waits once
      live.repeatAfterAccessQuestion?.();
      await vi.waitFor(() => expect(asked).toHaveLength(4), wait);
      const last = JSON.stringify(JSON.parse(asked.at(-1)!));
      expect(last.match(/which files are here/gu)?.length).toBeGreaterThanOrEqual(1);
      expect(last).toContain("file_list");
      expect(returned).toEqual([]);
    },
    90_000,
  );

  it("draws one row for the same trouble again, and changes nothing in it when it is over", async () => {
    const answers = [trouble, trouble, answered];
    const { live, asked, questions, troubles } = await chat(() => (answers.shift() ?? answered)());
    live.submit("hello");
    await vi.waitFor(() => expect(questions).toHaveLength(1), wait);
    live.repeatAfterAccessQuestion?.();
    await vi.waitFor(() => expect(questions).toHaveLength(2), wait);
    expect(questions[1]!.tries).toBe(2);
    live.repeatAfterAccessQuestion?.();
    await vi.waitFor(() => expect(asked).toHaveLength(3), wait);
    expect(new Set(troubles.map(({ drawn }) => drawn)).size).toBe(1);
    expect(troubles.map(({ keys }) => keys > 0)).toEqual([true, false, true, false]);
  }, 90_000);
});
