/** The card "Connect a model" that opened by itself: what is typed there is a message, and a command runs. */
import { afterEach, expect, it, vi } from "vitest";
import { ChatApp } from "./App.js";
import { CONSENT_SHORTCUT_ARM_MS } from "./consent-gesture.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { createMockTuiController } from "./mock-controller.js";
import type { TuiStatus } from "./types.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

const STATUS: TuiStatus = {
  model: "echo",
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
  keylessFallback: true,
};
const ENTER = "\r";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function openCard() {
  const sent: string[] = [];
  const mock = createMockTuiController({ schedule: () => {} });
  const { lastFrame, stdin } = render(
    <ChatApp
      controller={{ ...mock, modelOptionsNow: () => [], submit: (text) => void sent.push(text) }}
      initialStatus={STATUS}
      detectReusableLogins={() => []}
      columns={100}
      rows={40}
    />,
  );
  const screen = (): string => lastFrame() ?? "";
  const type = async (text: string) => {
    stdin.write(text);
    await pause(400);
  };
  await vi.waitFor(() => expect(screen()).toContain("First connect a model"));
  await type("fix the sum");
  await type(ENTER);
  await vi.waitFor(() => expect(screen()).toContain("Connect a model"));
  await pause(CONSENT_SHORTCUT_ARM_MS + 50);
  return { sent, screen, type };
}

it("runs a command that is typed on it", async () => {
  const { sent, screen, type } = await openCard();
  await type("/keys");
  await type(ENTER);
  await vi.waitFor(() => expect(screen()).toContain("/keys all shows every key."));
  expect(screen()).not.toContain("One of these is enough.");
  expect(sent).toEqual(["fix the sum"]);
});

it("runs nothing that is no command, and prints no key that stands behind one", async () => {
  const { sent, screen, type } = await openCard();
  await type("/nosuchcommand");
  await type(ENTER);
  expect(screen()).toContain("so Enter chose nothing");
  await type(["sk", "ant", "api03", "MADEUP0123456789"].join("-"));
  await type(ENTER);
  expect(sent).toEqual(["fix the sum"]);
  expect(screen()).not.toMatch(/MADEUP|[Uu]nknown command/u);
});

it("without a model /effort asks for one and opens the card, as /model does", async () => {
  const slashes: string[] = [];
  const mock = createMockTuiController({ schedule: () => {} });
  const { lastFrame, stdin } = render(
    <ChatApp
      controller={{ ...mock, modelOptionsNow: () => [], dispatchSlash: (text) => void slashes.push(text) }}
      initialStatus={STATUS}
      detectReusableLogins={() => []}
      columns={100}
      rows={40}
    />,
  );
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain("First connect a model: /login"));
  stdin.write("/effort");
  await pause(400);
  stdin.write(ENTER);
  await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/(?:Connect|Choose) a model\n/u));
  expect(lastFrame()).toMatch(/First connect a model\.(?!:)/u);
  expect(slashes).toEqual([]);
});

it("in a chat of a server that runs elsewhere /effort opens no card without a line to choose", async () => {
  const { dispatchSlash: _here, ...elsewhere } = createMockTuiController({ schedule: () => {} });
  const { lastFrame, stdin } = render(
    <ChatApp controller={elsewhere} initialStatus={STATUS} detectReusableLogins={() => []} columns={100} rows={40} />,
  );
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain("First connect a model: /login"));
  stdin.write("/effort");
  await pause(400);
  stdin.write(ENTER);
  await pause(600);
  expect(lastFrame()).not.toMatch(/Esc back|How long/u);
});
