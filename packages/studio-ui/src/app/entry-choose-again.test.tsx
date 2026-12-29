// A message in Graph waits for the person's own choice (presets/choose-again.ts): it goes out with the preset the page shows after it, and
// stays where it was written when the person stops, or when another conversation is shown by then.
import { Children, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActionHost } from "../presets/actions.test-helpers.js";
import type { GraphRoute } from "../router/routes.js";
import { StoryColumn, type StoryColumnProps } from "../story/StoryColumn.js";
import { EntryView } from "./EntryView.js";

const start = vi.fn();
let chooseAgain:
  | ((entry: { readonly id: string; readonly label: string }) => Promise<boolean> | undefined)
  | undefined;
let preset: { readonly id: string };
const connection = { info: { capabilities: [] } };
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
  useProject: () => ({ project: { threads: {}, runs: {} } }),
}));
vi.mock("../drift/DevEvents.js", async (original) => ({
  ...(await original<typeof import("../drift/DevEvents.js")>()),
  useDevState: () => ({ generation: 1 }),
}));
vi.mock("../run/useRun.js", () => ({
  ACTION_SETTLE_MS: 3000,
  useRun: () => ({ start, problem: undefined }),
}));
vi.mock("../presets/usePresets.js", () => ({ usePresets: () => ({ chosen: null, ref: preset }) }));
vi.mock("../editor/node-editors.js", () => ({ useNodeEditors: () => ({}) }));
vi.mock("../add-model/useEntryModel.js", () => ({ useEntryModel: () => undefined }));
vi.mock("../add-model/useModelGate.js", () => ({
  useModelGateContext: () => ({ beforeSend: undefined, chooseAgain }),
}));
vi.mock("../breakpoints/Breakpoints.js", () => ({
  useEntryBreakpoints: () => ({ set: { before: [], after: [] }, sendable: () => undefined }),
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
beforeEach(() => {
  threadId = "chat";
  preset = { id: "day" };
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
  host = new ActionHost(() => <Probe />);
  host.render();
});
function Probe() {
  const route: GraphRoute = { kind: "thread", threadId, runId: undefined, xray: 0 };
  story = storyProps(
    EntryView({ route, entryId: "support", theme: "light", navigate() {}, onThreadChange() {} }),
  )!;
  return null;
}
afterEach(() => {
  host.unmount();
  vi.unstubAllGlobals();
  start.mockClear();
  chooseAgain = undefined;
});

/** A message while the question is open: what is done meanwhile, and the answer to it. */
async function message(meanwhile: () => void, answer: boolean) {
  let answered!: (go: boolean) => void;
  chooseAgain = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        answered = resolve;
      }),
  );
  host.render();
  const sent = story.onSend("And order 8?");
  expect(chooseAgain).toHaveBeenCalledWith(expect.objectContaining({ id: "support" }));
  expect(start).not.toHaveBeenCalled();
  meanwhile();
  host.render();
  answered(answer);
  return sent;
}

it("goes out with the preset chosen in the question", async () => {
  expect(
    await message(() => {
      preset = { id: "night" };
    }, true),
  ).toBe(true);
  expect(start).toHaveBeenCalledExactlyOnceWith(
    "And order 8?",
    { kind: "thread", threadId: "chat" },
    expect.objectContaining({ preset: { id: "night" } }),
  );
});

it("stays where it was written when the person stops, or shows another conversation", async () => {
  expect(await message(() => undefined, false)).toBe(false);
  expect(
    await message(() => {
      threadId = "other";
    }, true),
  ).toBe(false);
  expect(start).not.toHaveBeenCalled();
});

it("goes at once when there is nothing to ask", () => {
  chooseAgain = () => undefined;
  host.render();
  void story.onSend("And order 8?");
  expect(start).toHaveBeenCalledTimes(1);
});
