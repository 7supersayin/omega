/** The question after a provider ended the model of the chat, in the whole chat, answered with Up, Down, Enter and Esc. */
import { render } from "ink-testing-library";
import { afterEach, expect, it, vi } from "vitest";
import type { AccessChoice } from "../ended-access.js";
import { ChatApp } from "./App.js";
import { keyAlone, noAnswerBefore, promptTakesEnter } from "./prompt-ready.test-helper.js";
import type { ChatTuiController, TuiEventHandlers, TuiModelOption, TuiStatus } from "./types.js";

const [UP, ENTER, ESC] = ["\u001b[A", "\r", "\u001b"];
const STATUS: TuiStatus = {
  model: "gpt-4.1",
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
  vendor: "openai",
};
const OPTION: TuiModelOption = {
  vendor: "openai",
  label: "OpenAI",
  defaultModel: "gpt-6.3-astra",
  configured: true,
  via: "env",
};
const DEARER: readonly AccessChoice[] = [
  {
    kind: "go-on",
    label: "Go on with gpt-6.3-astra, which costs more",
    vendor: "openai",
    model: "gpt-6.3-astra",
    insteadOfEnded: "may be dearer",
  },
  { kind: "choose-model", label: "Choose another model" },
];

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

async function ask(choices = DEARER, works = true) {
  noAnswerBefore();
  const done: string[] = [];
  let handlers: TuiEventHandlers | undefined;
  const controller: ChatTuiController = {
    start(next) {
      handlers = next;
      next.onModelOptions([OPTION]);
      next.onStatus({ statusLabel: "ready", busy: false });
    },
    stop() {},
    submit: (text) => done.push(`sent ${text}`),
    interrupt() {},
    resolveApproval() {},
    dismissAccessQuestion() {
      done.push("not now");
      handlers?.onAccessQuestion?.(undefined);
      handlers?.onTextReturned?.("message one");
    },
    async switchModel(vendor, model) {
      done.push(`${vendor} ${model ?? ""}`);
      if (!works) return { ok: false, reason: "no answer" };
      handlers?.onAccessQuestion?.(undefined);
      return { ok: true, vendor, model: model ?? "", providerId: vendor };
    },
  };
  const app = render(
    <ChatApp
      controller={controller}
      initialStatus={STATUS}
      keymapStore={{ load: () => ({}), save: () => {} }}
      detectReusableLogins={() => []}
    />,
  );
  cleanups.push(() => app.unmount());
  await vi.waitFor(() => expect(handlers).toBeDefined());
  handlers!.onMessage({
    id: "m1",
    role: "system",
    text: "OpenAI has ended gpt-4.1. Your message is kept.",
    failed: "OpenAI ended the model",
  });
  handlers!.onAccessQuestion?.({ vendor: "openai", title: "", choices, waits: 1 });
  const screen = () => app.lastFrame() ?? "";
  const press = async (key: string) => {
    app.stdin.write(key);
    await keyAlone();
  };
  await vi.waitFor(() => expect(screen()).toContain("Choose another model"));
  await promptTakesEnter();
  return { done, screen, press };
}

it("marks the list where the default costs more, and Esc leads from the list to the question and to the box", async () => {
  const { done, screen, press } = await ask();
  expect(screen()).toContain("❯ Choose another model");
  expect(screen()).toContain("Go on with gpt-6.3-astra, which costs more");
  expect(screen()).not.toContain("How do you want to go on?");
  await press(ENTER);
  await vi.waitFor(() => expect(screen()).toContain("Choose a model"));
  expect(screen()).not.toContain("Go on with");
  await press(ESC);
  await vi.waitFor(() => expect(screen()).toContain("❯ Choose another model"));
  expect(done).toEqual([]);
  await promptTakesEnter();
  await press(ESC);
  await vi.waitFor(() => expect(done).toEqual(["not now"]));
  await vi.waitFor(() => expect(screen()).toContain("message one"));
});

it("goes on with the default after Up and Enter", async () => {
  const { done, screen, press } = await ask();
  await press(UP);
  await vi.waitFor(() => expect(screen()).toContain("❯ Go on with gpt-6.3-astra"));
  await press(ENTER);
  await vi.waitFor(() => expect(done).toEqual(["openai gpt-6.3-astra"]));
  await vi.waitFor(() => expect(screen()).not.toContain("Choose another model"));
});

it("comes back when the change to the model did not work", async () => {
  const { done, screen, press } = await ask(DEARER, false);
  await press(UP);
  await press(ENTER);
  await vi.waitFor(() => expect(done).toEqual(["openai gpt-6.3-astra"]));
  await vi.waitFor(() => expect(screen()).toContain("Choose another model"));
});
