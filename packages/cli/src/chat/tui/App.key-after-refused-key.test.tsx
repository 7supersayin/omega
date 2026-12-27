/** A key that is pasted after a refused one must not go to the model behind the message that came back. */
import { render } from "ink-testing-library";
import { expect, it, vi } from "vitest";
import { ChatApp } from "./App.js";
import { createMockTuiController } from "./mock-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

const MESSAGE = "please look at the shop";
const KEY = ["sk", "ant", "api03", "made0up1".repeat(6)].join("-");
const STATUS: TuiStatus = {
  model: "sim-model",
  branch: "main",
  sandbox: true,
  turn: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  costPriced: false,
  bgTasks: 0,
  busy: false,
  statusLabel: "ready",
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function chat() {
  let handlers: TuiEventHandlers | undefined;
  const submit = vi.fn();
  const controller = {
    ...createMockTuiController({ schedule: () => {} }),
    start(h: TuiEventHandlers) {
      handlers = h;
      h.onStatus({ statusLabel: "ready", busy: false });
    },
    submit,
  } as ChatTuiController;
  const view = render(<ChatApp controller={controller} initialStatus={STATUS} columns={100} />);
  await vi.waitFor(() => expect(handlers).toBeDefined());
  await pause(100);
  return { ...view, submit, handlers: handlers! };
}

it("after any other failure a word is added behind the message, and nothing is lost", async () => {
  const { stdin, lastFrame, unmount, handlers } = await chat();
  handlers.onTextReturned!(MESSAGE);
  await vi.waitFor(() => expect(lastFrame()).toContain(MESSAGE));
  stdin.write(" and the cart");
  await vi.waitFor(() => expect(lastFrame()).toContain(`${MESSAGE} and the cart`));
  unmount();
}, 20_000);

it.each([
  ["pasted", `\u001b[200~${KEY}\u001b[201~`],
  ["typed at once", KEY],
])(
  "a key that is %s stands alone in the box, and does not go out with the message",
  async (_how, input) => {
    const { stdin, lastFrame, unmount, submit, handlers } = await chat();
    handlers.onTextReturned!(MESSAGE, undefined, true);
    await vi.waitFor(() => expect(lastFrame()).toContain(MESSAGE));
    stdin.write(input);
    await vi.waitFor(() => expect(lastFrame()).not.toContain(MESSAGE));
    expect(lastFrame()).not.toContain("made0up1");
    await pause(300);
    stdin.write("\r");
    await pause(300);
    expect(submit.mock.calls.flat().join(" ")).not.toContain("made0up1");
    unmount();
  },
  20_000,
);

it.each([
  ["two messages came back", ["", "second message"]],
  ["the person was writing", ["and one more thing"]],
])(
  "a pasted key is asked about and never goes out with the words, when %s",
  async (_when, [own, second]) => {
    const { stdin, lastFrame, unmount, submit, handlers } = await chat();
    if (own !== "") {
      stdin.write(own!);
      await vi.waitFor(() => expect(lastFrame()).toContain(own!));
    }
    handlers.onTextReturned!(MESSAGE, undefined, true);
    if (second !== undefined) handlers.onTextReturned!(second, undefined, true);
    await vi.waitFor(() => expect(lastFrame()).toContain(MESSAGE));
    await pause(100);
    stdin.write(`\u001b[200~${KEY}\u001b[201~`);
    await vi.waitFor(() => expect(lastFrame()).toContain("looks like a key"));
    expect(lastFrame()).not.toContain("made0up1");
    if (own !== "") expect(lastFrame()).toContain(own); // nothing that was written is lost
    await pause(300);
    stdin.write("\r");
    await pause(400);
    expect(submit.mock.calls.flat().join(" ")).not.toContain("made0up1");
    unmount();
  },
  20_000,
);

const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;
/** Made up, and different in each test: what was pasted once is known from then on. */
const plain = (end: string): string => "aB3dE5gH7jK9".repeat(4).slice(0, 32 - end.length) + end;
const google = (end: string): string =>
  `AIza${"aB3dE5gH7jK9".repeat(4).slice(0, 35 - end.length)}${end}`;
const RIGHT = "\u001b[C";

it.each([
  ["behind a word", [" and the cart", paste(KEY)], "made0up1", "look at the shop and the cartsk-"],
  [
    "behind a word, a key without a form",
    [" and why is", paste(plain("1a2b"))],
    "7jK9aB3d",
    "and why is••••••",
  ],
  [
    "behind a name",
    [" use MISTRAL_API_KEY=", paste(plain("2b3c"))],
    "7jK9aB3d",
    "use MISTRAL_API_KEY=••••••",
  ],
  ["straight before a word", [" ", paste(google("3c4d")), "now"], "7jK9aB3d", "AIz••••••now"],
  ["alone, without a form", [paste(plain("4d5e"))], "7jK9aB3d", "••••••"],
  ["typed by hand, without a form", [" use ", ...plain("5e6f")], undefined, undefined],
  ["over two lines", [" ", paste(`${KEY}\n9made0up1`)], "made0up1", "look at the shop sk-"],
  ["two of them", [" ", paste(KEY), paste(google("6f7a"))], "7jK9aB3d", "looks like a key"],
])(
  "after a refused key, a key is hidden and asked about: %s",
  async (_where, pieces, secret, shown) => {
    const { stdin, lastFrame, unmount, submit, handlers } = await chat();
    handlers.onTextReturned!(MESSAGE, undefined, true);
    await vi.waitFor(() => expect(lastFrame()).toContain(MESSAGE));
    await pause(50);
    if (pieces[0]!.startsWith(" ")) {
      stdin.write(RIGHT); // goes on with the message
      await pause(50);
    }
    for (const piece of pieces) {
      stdin.write(piece);
      await pause(piece.length === 1 ? 5 : 80);
    }
    if (shown !== undefined) await vi.waitFor(() => expect(lastFrame()).toContain(shown));
    if (secret !== undefined) expect(lastFrame()).not.toContain(secret);
    await pause(300);
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame()).toMatch(/Send (?:it|them) to the model\?/u));
    expect(submit).not.toHaveBeenCalled();
    unmount();
  },
  20_000,
);

it("a line for the shell stays one line, and shows nothing of the key", async () => {
  const { stdin, lastFrame, unmount, handlers } = await chat();
  handlers.onTextReturned!(MESSAGE, undefined, true);
  await vi.waitFor(() => expect(lastFrame()).toContain(MESSAGE));
  await pause(50);
  stdin.write("!echo MISTRAL_API_KEY=");
  await pause(80);
  stdin.write(paste(plain("7a8b")));
  await vi.waitFor(() => expect(lastFrame()).toContain("echo MISTRAL_API_KEY=••••••"));
  expect(lastFrame()).not.toContain("7jK9aB3d");
  unmount();
}, 20_000);

it("a long value is asked about only until a message has gone out", async () => {
  const { stdin, lastFrame, unmount, submit, handlers } = await chat();
  handlers.onTextReturned!(MESSAGE, undefined, true);
  await vi.waitFor(() => expect(lastFrame()).toContain(MESSAGE));
  await pause(50);
  stdin.write("hello there");
  await pause(80);
  stdin.write("\r");
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  await pause(100);
  const trace = plain("8b9c");
  stdin.write(`trace ${trace}`);
  await pause(80);
  stdin.write("\r");
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls.flat().join(" ")).toContain(trace);
  unmount();
}, 20_000);
