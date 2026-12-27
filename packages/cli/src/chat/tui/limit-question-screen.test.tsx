/**
 * A used-up cost limit in the full screen: the message that was not sent is held, and goes out once the person chose a higher
 * limit; a work that stopped in the middle goes on; and at "Stop here" the message is back in the box, unsent.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore, type ModelProvider, type ModelRequest } from "@omega/core";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { limitQuestion } from "../limit-question.js";
import { AccessEndedCard } from "./components/AccessEndedCard.js";
import { QUESTION_NEW_MS } from "./consent-gesture.js";
import { createLiveTuiController } from "./live-controller.js";
import { noAnswerBefore } from "./prompt-ready.test-helper.js";
import { defaultTuiTheme } from "./theme.js";
import type { ChatTuiController, TuiAccessQuestion, TuiEventHandlers } from "./types.js";
import { TYPING_PAUSE_MS } from "./typing-pause.js";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Every answer costs 0.60 dollars. A message on the zebra note looks at a file before it is answered. */
async function chat(limitUsd: number, model = "gpt-4.1") {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "omega-limit-question-"));
  cleanups.push(() =>
    rm(workspaceRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
  );
  await writeFile(path.join(workspaceRoot, "note.txt"), "the blue horse\n");
  const sent: string[] = [];
  const answer = (request: ModelRequest) => {
    const words = JSON.stringify(request.messages);
    sent.push(words);
    const usage = { inputTokens: 300_000, outputTokens: 10, totalTokens: 300_010 };
    return words.includes("zebra note") && !words.includes("the blue horse")
      ? {
          content: "",
          toolCalls: [{ id: "call_1", name: "file_read", arguments: { path: "note.txt" } }],
          usage,
        }
      : { content: `This is answer ${sent.length}.`, usage };
  };
  const provider: ModelProvider = {
    id: model,
    supports: ["text", "tools"],
    generate: async (request) => answer(request),
    async *stream(request) {
      const response = answer(request);
      if (response.content) yield { kind: "model.stream.delta", content: response.content };
      yield { kind: "model.stream.completed", response };
    },
  } as ModelProvider;
  const said: string[] = [];
  const returned: string[] = [];
  let question: TuiAccessQuestion | undefined;
  const handlers: TuiEventHandlers = {
    onMessage: (message) => {
      if (message.verboseOnly !== true) said.push(message.text);
    },
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: () => {},
    onApproval: () => {},
    onModelOptions: () => {},
    onSocietyTree: () => {},
    onExit: () => {},
    onTextReturned: (text) => returned.push(text),
    onAccessQuestion: (asked) => {
      question = asked;
    },
  };
  const controller: ChatTuiController = createLiveTuiController({
    io: { provider, memory: new InMemoryMemoryStore(), workspace: workspaceRoot },
    args: [
      "--model",
      model,
      "--no-society-auto",
      "--no-learning",
      "--max-budget-usd",
      String(limitUsd),
    ],
    workspaceRoot,
  });
  cleanups.push(async () => controller.stop());
  await controller.start(handlers);
  const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });
  return { controller, sent, said, returned, until, question: () => question };
}

describe("a used-up cost limit in the full screen", () => {
  it("holds the next message, and sends it once the limit is higher", async () => {
    const { controller, sent, said, returned, until, question } = await chat(0.5);
    controller.submit("hello one");
    await until(() =>
      expect(said.join("\n")).toContain("The limit of $0.50 for this chat is used up."),
    );
    expect(question()).toBeUndefined(); // the answer is there: nothing has to be decided yet
    expect(sent).toHaveLength(1);
    controller.submit("hello two");
    await until(() =>
      expect(question()?.title).toBe("The limit of $0.50 for this chat is used up."),
    );
    expect(question()?.waits).toBe(1);
    expect(sent).toHaveLength(1);
    controller.raiseLimit!(1.2);
    await until(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toContain("hello two");
    expect(question()).toBeUndefined();
    expect(said).toContain("This chat may cost up to $1.20 now.");
    expect(returned).toEqual([]);
    expect(said.join("\n")).not.toMatch(/\/budget|--max-budget-usd/u);
  }, 60_000);

  it("goes on in the middle of a work, behind what is done", async () => {
    const { controller, sent, until, question } = await chat(0.5);
    controller.submit("read my zebra note");
    await until(() => expect(question()?.waits).toBe(0));
    expect(sent).toHaveLength(1);
    controller.raiseLimit!(5);
    await until(() => expect(sent.length).toBeGreaterThan(1));
    expect(sent[1]).toContain("zebra note");
    expect(sent[1]).toContain("the blue horse");
  }, 60_000);

  it("shows the money before that, and a higher limit from there sends nothing", async () => {
    const { controller, sent, said, returned, until, question } = await chat(1);
    controller.submit("hello one");
    await until(() => expect(controller.money!()?.line).toBe("Money: $0.60 of $1.00"));
    expect(controller.money!()?.question).toMatchObject({ opened: true, waits: 0 });
    controller.raiseLimit!(2);
    await until(() => expect(said).toContain("This chat may cost up to $2.00 now."));
    expect(controller.money!()?.line).toBe("Money: $0.60 of $2.00");
    expect([sent.length, returned, question()]).toEqual([1, [], undefined]);
  }, 60_000);

  it("starts on a model without a known price, says so once, and sends nothing on it", async () => {
    const { controller, sent, said, returned, until } = await chat(5, "nobody-knows");
    const why =
      "Omega does not know what nobody-knows costs, so it cannot keep the limit of this chat.";
    const told = () => said.filter((text) => text.includes(why));
    expect(told()).toEqual([`${why} Nothing is sent on it. Choose another model to go on.`]);
    expect(said.join("\n")).not.toContain("Startup failed");
    controller.submit("hello one");
    await until(() => expect(returned).toEqual(["hello one"]));
    expect(told()).toHaveLength(2);
    expect(sent).toEqual([]);
  }, 60_000);

  it("lets a goal wait for the answer, and goes on with it", async () => {
    const { controller, sent, said, until, question } = await chat(0.5);
    controller.dispatchSlash!("/goal run read my zebra note --max-iterations 2");
    await until(() => expect(question()?.waits).toBe(0));
    expect(sent).toHaveLength(1);
    expect(said.join("\n")).not.toContain("goal loop stopped");
    controller.raiseLimit!(5);
    await until(() => expect(sent.length).toBeGreaterThan(1));
    await until(() => expect(said.join("\n")).toContain("goal loop stopped"));
    expect(said.join("\n")).not.toContain("the last turn failed");
  }, 60_000);

  it("gives the message back unsent at stop here", async () => {
    const { controller, sent, returned, until, question } = await chat(0.5);
    controller.submit("hello one");
    await until(() => expect(sent).toHaveLength(1));
    await until(() => controller.submit("hello two"));
    await until(() => expect(question()?.waits).toBe(1));
    controller.dismissAccessQuestion!();
    expect(returned).toEqual(["hello two"]);
    expect(question()).toBeUndefined();
    expect(sent).toHaveLength(1);
  }, 60_000);
});

describe("the question itself", () => {
  beforeEach(() => noAnswerBefore());

  const asked = limitQuestion({
    sentence: "The limit of $5.00 for this chat is used up.",
    higherUsd: 10,
  });
  /** The question on the screen, long enough that a key counts. */
  async function shown() {
    const onChoose = vi.fn();
    const toTheBox = vi.fn();
    const screen = render(
      <AccessEndedCard
        theme={defaultTuiTheme}
        title={asked.title}
        choices={asked.choices}
        waits={0}
        onChoose={onChoose}
        onStrayInput={toTheBox}
        draft={() => ""}
      />,
    );
    cleanups.push(async () => screen.unmount());
    const rows = () => (screen.lastFrame() ?? "").split("\n").map((row) => row.trim());
    await new Promise((resolve) => setTimeout(resolve, QUESTION_NEW_MS + TYPING_PAUSE_MS + 50));
    return { screen, rows, onChoose, toTheBox };
  }

  it("takes no number, which can be the answer to a question of the model", async () => {
    const { screen, rows, onChoose, toTheBox } = await shown();
    screen.stdin.write("1");
    await new Promise((resolve) => setTimeout(resolve, TYPING_PAUSE_MS + 50));
    expect(rows()).toContain("❯ Stop here");
    screen.stdin.write("\r");
    await vi.waitFor(() => expect(toTheBox).toHaveBeenCalledExactlyOnceWith("1"));
    expect(onChoose).not.toHaveBeenCalled();
    screen.stdin.write("\u001b[A");
    await vi.waitFor(() => expect(rows()).toContain("❯ Set another limit"));
  });

  it("opens on stop here, says nothing twice, and Esc stops", async () => {
    const { screen, rows, onChoose } = await shown();
    const words = rows().filter((row) => !/^[▄▀]*$/u.test(row));
    expect(words[0]).toBe("The limit of $5.00 for this chat is used up.");
    expect(words.slice(1, 4)).toEqual(["Go on, up to $10.00", "Set another limit", "❯ Stop here"]);
    screen.stdin.write("\u001b");
    await vi.waitFor(() => expect(onChoose).toHaveBeenCalledExactlyOnceWith(asked.choices[2]));
  });
});
