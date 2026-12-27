// A message in Graph, where the model picker is not on the page: the model chosen in Chat goes along (presets/next-run.ts). A message that is
// quicker than the list of models waits for it, and stays where it was written when another model would run.
import { Children, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActionHost } from "../presets/actions.test-helpers.js";
import type { GraphRoute } from "../router/routes.js";
import { StoryColumn, type StoryColumnProps } from "../story/StoryColumn.js";
import { EntryView } from "./EntryView.js";

const start = vi.fn();
const OWN = "house:dear",
  MODEL = "house:cheap";
let models: readonly { readonly id: string }[] | undefined;
let answer: readonly { readonly id: string }[];
const readModels = vi.fn(async () => {
  models = answer;
});
const catalog = {
  entryId: "support",
  defaultPresetId: null,
  presets: [],
  options: {
    agents: [{ agentId: "support", nodeId: "support", inline: false, model: OWN }],
    contextSchema: null,
    bridgeConfigurable: false,
    nodes: [],
    problems: [],
  },
};
const connection = { info: { capabilities: [] } };
const pausePoints = { set: { before: [], after: [] }, sendable: () => undefined };
const breakpoints = () => pausePoints;
vi.mock("react", async (original) =>
  (await import("../presets/actions.test-helpers.js")).hookReact(
    await original<typeof import("react")>(),
  ),
);
vi.mock("./hooks.js", async (original) => ({
  ...(await original<typeof import("./hooks.js")>()),
  useMediaQuery: () => true,
  useLoad: () => ({ state: "loading" }),
}));
vi.mock("../connection/ConnectionProvider.js", async (original) => ({
  ...(await original<typeof import("../connection/ConnectionProvider.js")>()),
  useConnection: () => ({ connection, epoch: 0, gate: { kind: "ready" } }),
  useLive: () => true,
}));
vi.mock("../changes/ProjectProvider.js", () => ({
  useProject: () => ({ project: { threads: { keeps: { model: "house:kept" } }, runs: {} } }),
}));
vi.mock("../drift/DevEvents.js", async (original) => ({
  ...(await original<typeof import("../drift/DevEvents.js")>()),
  useDevState: () => ({ generation: 1 }),
}));
vi.mock("../run/useRun.js", () => ({
  ACTION_SETTLE_MS: 3000,
  useRun: () => ({ start, problem: undefined }),
}));
vi.mock("../presets/usePresets.js", () => {
  const presets = () => ({ catalog, chosen: null, version: null, own: false, ref: null });
  return { usePresets: presets, presetsNow: presets };
});
vi.mock("../presets/useModelChoice.js", () => {
  const choice = () => {
    const chosen = models?.some((model) => model.id === MODEL) === true ? MODEL : undefined;
    return {
      models,
      remembered: MODEL,
      chosen,
      body: chosen === undefined ? {} : { model: chosen },
    };
  };
  return { useModelChoice: choice, modelsNow: choice, readModels: () => readModels() };
});
vi.mock("../editor/node-editors.js", () => ({ useNodeEditors: () => ({}) }));
vi.mock("../add-model/useEntryModel.js", () => ({ useEntryModel: () => undefined }));
vi.mock("../add-model/useModelGate.js", () => ({
  useModelGateContext: () => ({ beforeSend: undefined, chooseAgain: () => undefined }),
}));
vi.mock("../breakpoints/Breakpoints.js", () => ({
  useEntryBreakpoints: () => breakpoints(),
}));
vi.mock("../fork/plan-preview.js", async (original) => ({
  ...(await original<typeof import("../fork/plan-preview.js")>()),
  usePlanPreview: () => undefined,
}));
vi.mock("../graph/map-overlay.js", () => ({ useMapOverlay: () => ({}) }));
vi.mock("./useShownTotals.js", () => ({ useShownTotals: () => undefined }));
vi.mock("./header-slot.js", () => ({ useHeaderSlot: () => null }));
vi.mock("./workspace-actions.js", () => ({
  useWorkspaceActions: () => ({ actions: [], sheet: null }),
}));
vi.mock("./run-drawer.js", () => ({
  RunDrawerHost: () => null,
  useRunDrawer: () => ({ open: undefined }),
}));

function storyProps(tree: ReactNode): StoryColumnProps | undefined {
  for (const element of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode }>(element)) continue;
    if (element.type === StoryColumn) return element.props as StoryColumnProps;
    const found = storyProps(element.props.children);
    if (found) return found;
  }
  return undefined;
}
let host: ActionHost;
let story: StoryColumnProps;
let threadId: string;
function Probe() {
  const route: GraphRoute = { kind: "thread", threadId, runId: undefined, xray: 0 };
  story = storyProps(
    EntryView({ route, entryId: "support", theme: "light", navigate() {}, onThreadChange() {} }),
  )!;
  return null;
}
beforeEach(() => {
  threadId = "chat";
  models = undefined;
  answer = [{ id: OWN }, { id: MODEL }];
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
});
const open = () => {
  host = new ActionHost(() => <Probe />);
  host.render();
};
afterEach(() => {
  host.unmount();
  vi.unstubAllGlobals();
  start.mockClear();
  readModels.mockReset().mockImplementation(async () => {
    models = answer;
  });
});

it("reads the models by itself, and the message goes out with the chosen one", async () => {
  open();
  await host.settle();
  host.render();
  expect(readModels).toHaveBeenCalled();
  expect(story.runNote).toBe(`model: ${MODEL}`);
  void story.onSend("And order 8?");
  expect(start).toHaveBeenCalledExactlyOnceWith(
    "And order 8?",
    { kind: "thread", threadId: "chat" },
    expect.objectContaining({ model: MODEL }),
  );
});

/** A message while the list is on its way; it comes after `meanwhile`. */
async function quick(meanwhile: () => void = () => undefined) {
  let come!: () => void;
  const coming = new Promise<void>((resolve) => (come = resolve));
  readModels.mockImplementation(async () => {
    await coming;
    models = answer;
    host.render();
  });
  open();
  const sent = story.onSend("And order 8?");
  host.render();
  expect(story.runNote).toBe("Checking which model runs…");
  expect(await story.onSend("And order 8?")).toBe(false);
  expect(start).not.toHaveBeenCalled();
  meanwhile();
  host.render();
  come();
  return sent;
}

it("a message that is quicker than the list goes out with the chosen model too", async () => {
  expect(await quick()).toBe(true);
  expect(start).toHaveBeenCalledExactlyOnceWith(
    "And order 8?",
    { kind: "thread", threadId: "chat" },
    expect.objectContaining({ model: MODEL }),
  );
});

it("stays where it was written when another model would run, and says which one; the next one goes", async () => {
  answer = [{ id: OWN }];
  expect(await quick()).toBe(false);
  host.render();
  const why = `${MODEL} was chosen here but cannot be used just now, so ${OWN} runs.`;
  expect(story.problem).toBe(
    "Nothing was sent yet, because another model than the one chosen here would run. Send again to go on.",
  );
  expect(story.runNote).toBe(why);
  expect(start).not.toHaveBeenCalled();
  void story.onSend("And order 8?");
  expect(start).toHaveBeenCalledTimes(1);
});

it("names the model that the chat keeps for itself, when the chosen one cannot be used", async () => {
  answer = [{ id: OWN }];
  threadId = "keeps";
  open();
  await host.settle();
  host.render();
  expect(story.runNote).toBe(
    `${MODEL} was chosen here but cannot be used just now, so house:kept runs.`,
  );
});

it("stays where it was written when another conversation is shown by then", async () => {
  expect(
    await quick(() => {
      threadId = "other";
    }),
  ).toBe(false);
  expect(start).not.toHaveBeenCalled();
});
