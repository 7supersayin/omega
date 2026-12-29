import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  endingLocalAnswers,
  LOCAL_ANSWER_TOKENS,
  MOST_SILENT_BEHIND_CALLS_MS,
  notingOwnNumber,
  saidOnce,
  SILENT_BEHIND_CALLS_MS,
  stoppedAnswerLine,
} from "./local-answer-end.js";

type Kind = "ollama" | "ollama-cloud" | "ollama-own-limit" | "lm-studio" | "llama.cpp" | "proxy";
type Part = string | object | { readonly wait: number };
const MODEL = "small";
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

/** A server of `kind` that answers each chat request with the next of `answers`: lines, and waits between them. */
function serverOf(kind: Kind, ...answers: readonly (readonly Part[])[]) {
  const asked: Record<string, unknown>[] = [];
  let left = 0;
  const send = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/ps") return kind.startsWith("ollama") ? json({ models: [] }) : json({}, 404);
    if (path === "/api/show")
      return json({
        model_info: {},
        ...(kind === "ollama-cloud" ? { remote_host: "https://ollama.com" } : {}),
        ...(kind === "ollama-own-limit" ? { parameters: "num_predict    200" } : {}),
      });
    if (path === "/api/v0/models") return kind === "lm-studio" ? json({ data: [] }) : json({}, 404);
    if (path === "/props")
      return kind === "llama.cpp" ? json({ default_generation_settings: {} }) : json({}, 404);
    if (path === "/api/tags") return json({ models: [] });
    asked.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
    const parts = answers[asked.length - 1] ?? answers.at(-1)!;
    const encoder = new TextEncoder();
    let isOver = false;
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(out) {
          for (const part of parts) {
            if (typeof part === "object" && "wait" in part)
              await new Promise((done) => setTimeout(done, part.wait));
            else if (!isOver)
              out.enqueue(
                encoder.encode(typeof part === "string" ? part : `${JSON.stringify(part)}\n`),
              );
          }
          if (!isOver) out.close();
        },
        cancel() {
          isOver = true;
          left += 1;
        },
      }),
    );
  });
  return { send: send as unknown as typeof fetch, asked, left: () => left, calls: send };
}

const NATIVE = "http://127.0.0.1:11434/api/chat";
const COMPAT = "http://127.0.0.1:11434/v1/chat/completions";
const OPTIONS = { model: MODEL, baseUrl: "http://127.0.0.1:11434/v1", vendor: "ollama" };
const user = (content: string) => ({ role: "user", content });
const request = (words = "Look around.", more: object = {}): RequestInit => ({
  method: "POST",
  body: JSON.stringify({
    model: MODEL,
    stream: true,
    tools: [{}],
    messages: [user(words)],
    ...more,
  }),
});
const SHOW = "http://127.0.0.1:11434/api/show";
/** The filter once it knows the server: Omega has asked Ollama about the model, or a message with tools went out before. */
async function knowing(server: ReturnType<typeof serverOf>, kind: Kind): Promise<typeof fetch> {
  const isOllama = kind.startsWith("ollama");
  const send = endingLocalAnswers(server.send, isOllama ? OPTIONS : { ...OPTIONS, vendor: "own" });
  if (isOllama)
    await (await send(SHOW, { method: "POST", body: JSON.stringify({ model: MODEL }) })).json();
  else {
    await read(await send(COMPAT, request()));
    await vi.waitFor(() =>
      expect(paths(server)).toContain(kind === "lm-studio" ? "/api/v0/models" : "/props"),
    );
    await new Promise((done) => setTimeout(done, 5));
    server.asked.length = 0;
  }
  return send;
}
const paths = (server: ReturnType<typeof serverOf>) =>
  server.calls.mock.calls.map(([input]) => new URL(String(input)).pathname);
const said = (content: string) => ({ message: { role: "assistant", content }, done: false });
const called = (name: string) => ({
  message: { role: "assistant", content: "", tool_calls: [{ function: { name, arguments: {} } }] },
  done: false,
});
const ended = (done_reason: string) => ({ message: { content: "" }, done: true, done_reason });
const sse = (delta: object, finish_reason: string | null = null): string =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const DONE = "data: [DONE]\n\n";
const lines = (text: string) =>
  text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { done?: boolean; done_reason?: string });

/** What Omega has read when the answer ended or was stopped. */
async function read(
  response: Response,
): Promise<{ readonly text: string; readonly error?: Error }> {
  const [reader, decoder] = [response.body!.getReader(), new TextDecoder()];
  let text = "";
  for (;;) {
    try {
      const { done, value } = await reader.read();
      if (done) return { text };
      text += decoder.decode(value, { stream: true });
    } catch (error) {
      return { text, error: error as Error };
    }
  }
}

describe("an answer of a model on one's own computer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends when nothing comes behind whole calls, and they run", async () => {
    const hour = { wait: 3_600_000 };
    const server = serverOf("ollama", [called("shell"), called("grep"), hour, ended("stop")]);
    const send = endingLocalAnswers(server.send, OPTIONS);
    const answer = read(await send(NATIVE, request()));
    await vi.advanceTimersByTimeAsync(SILENT_BEHIND_CALLS_MS - 1_000);
    expect(server.left()).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    const { text, error } = await answer;
    expect(error).toBeUndefined();
    expect(server.left()).toBe(1); // the server stops writing
    expect(lines(text).slice(0, 2)).toEqual([called("shell"), called("grep")]);
    expect(lines(text).at(-1)).toMatchObject({ done: true, done_reason: "stop" });
  });

  it("gets the time for a long file behind a call, once it was asked for a third time", async () => {
    const slow = [
      called("shell"),
      { wait: 2 * SILENT_BEHIND_CALLS_MS },
      called("file_write"),
      ended("stop"),
    ];
    const server = serverOf("ollama", slow);
    const send = endingLocalAnswers(server.send, OPTIONS);
    const step = request("Write it.", {
      messages: [user("Write it."), { role: "tool", content: "ok" }],
    });
    const calls: number[] = [];
    for (const init of [request("Write it."), step, step, request("Another one.")]) {
      const answer = read(await send(NATIVE, init));
      await vi.advanceTimersByTimeAsync(3 * SILENT_BEHIND_CALLS_MS);
      calls.push(lines((await answer).text).length);
    }
    // One call and the end, twice; then both calls and the end; and a new message begins anew.
    expect(calls).toEqual([2, 2, 3, 2]);
  });

  it("on a slow computer waits ten times as long as the calls took, and never more than a quarter of an hour", async () => {
    const minute = 60_000;
    for (const [calledAfter, writes, whole] of [
      [45_000, 7 * minute, true], // a long file behind a short call
      [4_000, 7 * minute, false],
      [2 * minute, 14 * minute, true], // the first message, with the chat to read
      [2 * minute, MOST_SILENT_BEHIND_CALLS_MS + minute, false],
    ] as const)
      for (const isRead of [false, true]) {
        // `isRead`: like Ollama, which sends its headers only when it has read the chat.
        const [reads, calls] = isRead ? [calledAfter - 3_000, 3_000] : [0, calledAfter];
        const parts = [
          { wait: calls },
          called("shell"),
          { wait: writes },
          called("file_write"),
          ended("stop"),
        ];
        const server = serverOf("ollama", parts);
        const send = endingLocalAnswers(
          (async (input: string, init: RequestInit) => {
            if (input === NATIVE) await new Promise((done) => setTimeout(done, reads));
            return server.send(input, init);
          }) as typeof fetch,
          OPTIONS,
        );
        const answer = send(NATIVE, request()).then(read);
        await vi.advanceTimersByTimeAsync(60 * minute);
        const count = lines((await answer).text).length;
        expect(count, `${calledAfter}, ${writes}, ${isRead}`).toBe(whole ? 3 : 2);
      }
  });

  it("is ended twice for each message by itself, whatever else asks the server", async () => {
    const server = serverOf("ollama", [called("shell"), { wait: 3_600_000 }, ended("stop")]);
    const send = endingLocalAnswers(server.send, OPTIONS);
    const step = (words: string) =>
      request(words, { messages: [user(words), { role: "tool", content: "ok" }] });
    for (const init of [request("Mine"), request("A helper's"), step("A helper's"), step("Mine")]) {
      const answer = read(await send(NATIVE, init));
      await vi.advanceTimersByTimeAsync(SILENT_BEHIND_CALLS_MS + 1_000);
      expect(lines((await answer).text)).toHaveLength(2);
    }
    expect(server.left()).toBe(4);
  });

  it("has all the time before its first call, and while words come", async () => {
    const wait = { wait: SILENT_BEHIND_CALLS_MS - 1 };
    const parts = [
      { wait: 1_800_000 },
      called("file_write"),
      wait,
      said("a"),
      wait,
      said("b"),
      ended("stop"),
    ];
    const server = serverOf("ollama", parts);
    const answer = read(await endingLocalAnswers(server.send, OPTIONS)(NATIVE, request()));
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(lines((await answer).text)).toHaveLength(4);
    expect(server.left()).toBe(0);
  });
});

describe("the longest answer", () => {
  it.each([
    ["ollama", NATIVE, { options: { num_predict: LOCAL_ANSWER_TOKENS } }],
    ["ollama", COMPAT, { max_tokens: LOCAL_ANSWER_TOKENS }],
    ["lm-studio", COMPAT, { max_tokens: LOCAL_ANSWER_TOKENS }],
    ["llama.cpp", COMPAT, { max_tokens: LOCAL_ANSWER_TOKENS }],
  ] as const)("is asked for at %s (%s)", async (kind, url, limit) => {
    const server = serverOf(kind, [url === NATIVE ? ended("stop") : DONE]);
    const send = await knowing(server, kind);
    await read(await send(url, request()));
    expect(server.asked[0]).toEqual({ ...JSON.parse(String(request().body)), ...limit });
  });

  it.each(["ollama-cloud", "proxy"] as const)(
    "is not said to %s, whose requests and answers stay letter for letter",
    async (kind) => {
      const again = said("The same line.\n".repeat(2_000));
      const server = serverOf(kind, [called("shell"), again, ended("length")]);
      const init = request();
      const first = endingLocalAnswers(server.send, {
        ...OPTIONS,
        vendor: kind === "proxy" ? "own" : "ollama",
      });
      for (const send of [first, await knowing(server, kind)]) {
        server.asked.length = 0;
        const { text, error } = await read(await send(NATIVE, init));
        expect(error).toBeUndefined();
        expect(server.calls.mock.calls.some(([, sent]) => sent === init)).toBe(true);
        expect(server.asked).toEqual([JSON.parse(String(init.body))]);
        expect(lines(text)).toEqual([called("shell"), again, ended("length")]);
      }
    },
  );

  it("is the person's own, or that of the model file, where there is one", async () => {
    const own = request("Look.", { options: { num_ctx: 8_192, num_predict: 1 } });
    const server = serverOf("ollama", [ended("length")]);
    const send = await knowing(server, "ollama");
    await read(await send(NATIVE, own));
    expect(server.asked[0]).toEqual(JSON.parse(String(own.body)));
    const compat = request("Look.", { max_completion_tokens: 500 });
    await read(await send(COMPAT, compat));
    expect(server.asked[1]).toEqual(JSON.parse(String(compat.body)));
    const file = serverOf("ollama-own-limit", [ended("length")]);
    const { error } = await read(
      await (await knowing(file, "ollama-own-limit"))(NATIVE, request()),
    );
    expect(file.asked[0]).toEqual(JSON.parse(String(request().body)));
    expect(error).toBeUndefined();
  });

  it("is ours in place of a larger one of a one-shot's own, and of no other", async () => {
    const ask = async (url: string, more: object) => {
      const server = serverOf("ollama", [url === NATIVE ? ended("stop") : DONE]);
      await read(await (await knowing(server, "ollama"))(url, request("Look.", more)));
      return server.asked[0]!;
    };
    const native = { options: { num_ctx: 32_768, num_predict: 65_536 } };
    // As `omega web`, `omega society run` and `omega mcp serve` send the number of their flag.
    expect((await ask(NATIVE, native)).options).toEqual(native.options);
    expect((await ask(COMPAT, { max_tokens: 40_000 })).max_tokens).toBe(40_000);
    notingOwnNumber({});
    expect((await ask(NATIVE, native)).options).toEqual({
      num_ctx: 32_768,
      num_predict: LOCAL_ANSWER_TOKENS,
    });
    expect((await ask(COMPAT, { max_tokens: 65_536 })).max_tokens).toBe(LOCAL_ANSWER_TOKENS);
    const other = await ask(COMPAT, { max_completion_tokens: 65_536 });
    expect([other.max_completion_tokens, other.max_tokens]).toEqual([
      LOCAL_ANSWER_TOKENS,
      undefined,
    ]);
    expect((await ask(NATIVE, { options: { num_predict: 200 } })).options).toEqual({
      num_predict: 200,
    });
    notingOwnNumber({ baseMaxOutputTokens: 65_536 });
    expect((await ask(NATIVE, native)).options).toEqual(native.options);
  });

  it("lets whole calls run, and leaves a half one to core", async () => {
    const native = serverOf("ollama", [called("shell"), ended("length")]);
    const whole = await read(await (await knowing(native, "ollama"))(NATIVE, request()));
    expect(lines(whole.text).at(-1)).toMatchObject({ done_reason: "stop" });
    const call = (args: string) =>
      sse({ tool_calls: [{ index: 0, id: "c", function: { name: "shell", arguments: args } }] });
    const end = sse({}, "length") + DONE;
    for (const [args, reason] of [
      ['"ls"}', "tool_calls"],
      ['"ls', "length"],
    ] as const) {
      const server = serverOf("llama.cpp", [call('{"command":'), call(args), end]);
      const { text } = await read(await (await knowing(server, "llama.cpp"))(COMPAT, request()));
      expect(text).toContain(`"finish_reason":"${reason}"`);
      expect(text.endsWith(DONE)).toBe(true);
    }
  });

  it("says so when it is reached and nothing can be shown, and goes on as before when there are words", async () => {
    const nothing = serverOf("ollama", [ended("length")]);
    const { error } = await read(await (await knowing(nothing, "ollama"))(NATIVE, request()));
    expect(stoppedAnswerLine(error!.message)).toBe(
      "The model came to no end with this answer, so I stopped it. Try again or /model for another one.",
    );
    const some = serverOf("ollama", [said("A long story"), ended("length")]);
    const kept = await read(await (await knowing(some, "ollama"))(NATIVE, request()));
    expect(kept.error).toBeUndefined();
    expect(lines(kept.text).at(-1)).toMatchObject({ done_reason: "length" });
  });
});

describe("the same text over and over", () => {
  const LINE = "Then I check the folder src again.\n";
  const BLOCK = `${"A longer passage with several sentences, each a little different. ".repeat(3)}\n${LINE}The end of it.\n`;
  const answerOf = async (parts: readonly Part[], words?: string, url = NATIVE) => {
    const server = serverOf("ollama", parts);
    const result = await read(await endingLocalAnswers(server.send, OPTIONS)(url, request(words)));
    return { ...result, left: server.left() };
  };
  const pieces = (text: string) => (text.match(/[^]{1,37}/gu) ?? []).map(said);

  it.each([
    ["one line", LINE.repeat(400)],
    ["a longer passage", BLOCK.repeat(80)],
    ["one word", "again ".repeat(3_000)],
    ["one sign", "!".repeat(20_000)],
  ])("is stopped: %s", async (_name, again) => {
    const { text, error, left } = await answerOf([
      ...pieces(`Let me see.\n${again}`),
      ended("stop"),
    ]);
    expect(stoppedAnswerLine(error!.message)).toBe(
      "The model kept repeating itself, so I stopped it. Try again or /model for another one.",
    );
    expect(Object.getOwnPropertyDescriptor(error, "transportRetryFinal")?.value).toBe(true);
    expect(text).toContain("Let me see."); // what was written has reached the screen
    expect(text.length).toBeLessThan(2_000_000);
    expect(left).toBe(1);
  });

  it("is stopped in the model's thinking and over chat completions as well", async () => {
    const thinking = (content: string) => ({
      message: { content: "", thinking: content },
      done: false,
    });
    const native = await answerOf([
      ...(LINE.repeat(400).match(/[^]{1,50}/gu) ?? []).map(thinking),
      ended("stop"),
    ]);
    expect(native.error?.message).toContain("repeating itself");
    const compat = LINE.repeat(400)
      .match(/[^]{1,50}/gu)!
      .map((content) => sse({ content }));
    expect((await answerOf([...compat, DONE], undefined, COMPAT)).error?.message).toContain(
      "repeating itself",
    );
  });

  it.each([
    ["asked for", LINE.repeat(300), `Write "${LINE.trim()}" three hundred times.`],
    [
      "asked for, cut somewhere else",
      LINE.repeat(300),
      "write then i check the folder SRC again!! 300 times",
    ],
    [
      "an empty table of 160 rows",
      "| pending | none | open |\n".repeat(160),
      "Make me a table with 160 empty rows.",
    ],
    ["110 lines to fill in", `  { "name": "", "price": 0, "stock": 0 },\n`.repeat(110), undefined],
    ["a refrain", `${"la ".repeat(60)}\n`.repeat(30), undefined],
    ["zeros as base64", "AAAAAAAAAAAAAAAA".repeat(300), undefined],
    ["equal cells of a page", `<td class="cell empty">&nbsp;</td>\n`.repeat(140), undefined],
    ["a table of zeros", `${"0, ".repeat(30)}\n`.repeat(60), undefined],
    [
      "lines that differ",
      Array.from({ length: 900 }, (_, nth) => `${nth}. Check the folder.`).join("\n"),
      undefined,
    ],
    [
      "a line that comes back now and then",
      Array.from({ length: 300 }, (_, nth) => `case ${nth}:\n${LINE}`).join(""),
      undefined,
    ],
  ])("is not stopped: %s", async (_name, text, asked) => {
    const parts = [...pieces(text), ended("stop")];
    const { error, text: seen } = await answerOf(parts, asked);
    expect(error).toBeUndefined();
    expect(lines(seen)).toHaveLength(parts.length);
  });
});

it("a stopped answer stands in the conversation with the repeated text only once", () => {
  const line = "Then I check the folder src again.";
  const before = "Let me see.\nThere is a README.\n";
  expect(saidOnce(`${before}${`${line}\n`.repeat(400)}Then I check`)).toBe(
    `${before}${line}\n[the same again and again]`,
  );
  expect(saidOnce(`${before}${"again ".repeat(3_000)}`)).toBe(
    `${before}again\n[the same again and again]`,
  );
  const other = Array.from({ length: 900 }, (_, nth) => `${nth}. Check the folder.`).join("\n");
  for (const text of [other, `${line}\n`.repeat(20), ""]) expect(saidOnce(text)).toBe(text);
});

describe("what is asked of the server", () => {
  it("is nothing for Ollama, whose word on the model is overheard", async () => {
    const server = serverOf("ollama", [said("Hello."), ended("stop")]);
    const send = await knowing(server, "ollama");
    for (let nth = 0; nth < 3; nth += 1) await read(await send(NATIVE, request()));
    expect(paths(server)).toEqual(["/api/show", ...Array.from({ length: 3 }, () => "/api/chat")]);
    const script = serverOf("ollama", [said("Hello."), ended("stop")]);
    await read(await endingLocalAnswers(script.send, OPTIONS)(NATIVE, request()));
    expect(paths(script)).toEqual(["/api/chat"]);
  });

  it("is asked of the others behind the first message with tools, which waits for nothing", async () => {
    const script = serverOf("llama.cpp", [DONE]);
    const own = { ...OPTIONS, vendor: "own" };
    await read(
      await endingLocalAnswers(script.send, own)(COMPAT, request("Hi", { tools: undefined })),
    );
    expect(paths(script)).toEqual(["/v1/chat/completions"]);
    const never = serverOf("llama.cpp", [DONE]);
    const send = endingLocalAnswers(
      ((input: string, init: RequestInit) =>
        String(input).endsWith("/chat/completions")
          ? never.send(input, init)
          : new Promise(() => undefined)) as typeof fetch,
      own,
    );
    expect((await read(await send(COMPAT, request()))).text).toBe(DONE);
  });

  it("is asked before an answer is stopped, and nothing is stopped while nobody can tell", async () => {
    const again = said("The same line.\n".repeat(2_000));
    const server = serverOf("ollama", [again, again, ended("stop")]);
    let isDown = true;
    const send = endingLocalAnswers(
      (async (input: string, init: RequestInit) => {
        if (isDown && String(input).endsWith("/api/ps")) throw new TypeError("fetch failed");
        return server.send(input, init);
      }) as typeof fetch,
      OPTIONS,
    );
    expect((await read(await send(NATIVE, request()))).error).toBeUndefined();
    isDown = false;
    expect((await read(await send(NATIVE, request()))).error?.message).toContain(
      "repeating itself",
    );
    await send("http://127.0.0.1:11434/api/tags"); // nothing else is looked at
    expect(server.calls.mock.lastCall![0]).toBe("http://127.0.0.1:11434/api/tags");
  });

  it("never probes /api/ps, /api/v0/models, or /props on an explicitly configured authenticated custom proxy", async () => {
    const server = serverOf("proxy", [DONE]);
    const send = endingLocalAnswers(server.send, { ...OPTIONS, vendor: "cliproxy", customProxy: true });
    expect(send).toBe(server.send);
  });
});
