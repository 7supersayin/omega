/** The question about work of a closed window, as the chat makes it, in the whole chat: which keys take the work up. */
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { waitingWorkChoices } from "../ended-access.js";
import { ChatApp } from "./App.js";
import { keyAlone, noAnswerBefore, promptTakesEnter } from "./prompt-ready.test-helper.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

const [UP, ENTER, ESC, CTRL_C] = ["\u001b[A", "\r", "\u001b", "\u0003"];
const STATUS: TuiStatus = {
  model: "gpt-6.2-sol",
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
const PAID = "Go on with OpenAI (gpt-6.2-sol), each request charged to your saved OpenAI key";
const PLAN = { vendor: "anthropic", isOnPlan: true };
const work = { sessionId: "chat-1", since: 0, until: Date.now() + 3_600_000, noted: "a", ...PLAN };

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

async function ask(here: { readonly vendor: string; readonly isOnPlan: boolean }) {
  noAnswerBefore();
  const done: string[] = [];
  let handlers: TuiEventHandlers | undefined;
  const controller: ChatTuiController = {
    start(next) {
      handlers = next;
      next.onStatus({ statusLabel: "ready", busy: false });
    },
    stop() {},
    submit: (text) => done.push(`sent ${text}`),
    interrupt() {},
    resolveApproval() {},
    claimWork() {
      done.push("took it");
      handlers?.onAccessQuestion?.(undefined);
      return false;
    },
    dismissAccessQuestion() {
      done.push("not now");
      handlers?.onAccessQuestion?.(undefined);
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
  const choices = waitingWorkChoices(work, here, PAID);
  const title = "Your work waits since 13:37. Go on?";
  handlers!.onAccessQuestion?.({ vendor: here.vendor, title, choices, waits: 0 });
  const screen = () => (app.lastFrame() ?? "").replace(/\s+/gu, " ");
  const press = async (key: string) => {
    app.stdin.write(key);
    await keyAlone();
  };
  await vi.waitFor(() => expect(screen()).toContain(title));
  await promptTakesEnter();
  return { done, screen, press };
}

describe("work of a closed window, where another connection would pay for it", () => {
  const key = { vendor: "openai", isOnPlan: false };

  it.each([
    ["Enter", ENTER],
    ["Esc", ESC],
    ["Ctrl+C", CTRL_C],
  ])("is not taken up by %s: the mark stands on Not now", async (_name, pressed) => {
    const { done, screen, press } = await ask(key);
    expect(screen()).toContain(PAID);
    expect(screen()).toContain("❯ Not now");
    await press(pressed);
    await vi.waitFor(() => expect(screen()).not.toContain("Your work waits"));
    expect(done).toEqual(["not now"]);
  });

  it("is taken up by the line itself", async () => {
    const { done, press } = await ask(key);
    await press(UP);
    await press(ENTER);
    await vi.waitFor(() => expect(done).toEqual(["took it"]));
  });

  it("is not taken up by a number: it may be the answer to something else", async () => {
    const { done, screen, press } = await ask(key);
    await press("1");
    await press(ENTER);
    expect(done).toEqual([]);
    expect(screen()).toContain("❯ Not now");
    await press(ESC);
    await vi.waitFor(() => expect(done).toEqual(["not now"]));
  });

  it("is not marked for another plan either: who pays is a choice", async () => {
    const { screen } = await ask({ vendor: "openai", isOnPlan: true });
    expect(screen()).toContain("❯ Not now");
  });
});

it("is one Enter with the same plan, and Esc is not now", async () => {
  const same = await ask(PLAN);
  expect(same.screen()).toMatch(/❯ Go on by itself (?:at|tomorrow at) \d\d:\d\d Not now/u);
  await same.press(ENTER);
  await vi.waitFor(() => expect(same.done).toEqual(["took it"]));
  const again = await ask(PLAN);
  await again.press(ESC);
  await vi.waitFor(() => expect(again.done).toEqual(["not now"]));
});
