// @vitest-environment jsdom
// The runs list for two people on one open page: what More filters read for the one before is not offered to the next, and the
// runs that one person began to stop are never stopped with the next one's key.
import type { StudioInfo } from "@omega/studio-protocol/client";
import { STUDIO_RUN_STATS_STATUSES } from "@omega/studio-protocol";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConnectionProvider, useConnection } from "../connection/ConnectionProvider.js";
import { StudioConnection } from "../connection/connection.js";
import { runsFilterOf } from "../router/routes.js";
import { RunsMoreFilters } from "./RunsMoreFilters.js";
import { stopRuns } from "./StopRuns.js";

const host = document.createElement("div");
let root: Root;
let connection: StudioConnection;
/** What the views of the person who is on the page hold. */
let own: StudioConnection;
/** Each request as "<key> <path>". */
let sent: string[];
/** Held back by a test: every answer but the one about a key. */
let slow: Promise<void> | undefined;

/** The person, the model and the feedback key of each page key. */
const PEOPLE: Readonly<Record<string, readonly [string, string, string]>> = {
  first: ["ada", "ada-model", "ada-score"],
  second: ["ben", "ben-model", "ben-score"],
};
const slice = (feedbackKey: string) => ({
  runs: 1,
  statuses: Object.fromEntries(
    STUDIO_RUN_STATS_STATUSES.map((status) => [status, status === "succeeded" ? 1 : 0]),
  ),
  finished: 1,
  errors: 0,
  errorRate: 0,
  latency: { timed: 0, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null },
  tokens: { input: 0, output: 0, reasoning: 0, total: 0 },
  cost: { usd: null, pricedCalls: 0, unpricedCalls: 0, unpriced: [] },
  feedback: [{ key: feedbackKey, count: 1, mean: 1 }],
  feedbackKeysCut: false,
});
const analytics = (model: string, feedbackKey: string, query: URLSearchParams) => {
  const start = query.get("since")!;
  const end = query.get("until")!;
  const total = slice(feedbackKey);
  return {
    protocol: "studio-run-analytics/1",
    window: { since: start, until: end, bucket: "day", by: "model" },
    maxRuns: 10_000,
    read: 1,
    truncated: false,
    unreadable: 0,
    total,
    buckets: [{ start, end, total, groups: [{ key: model, ...total }], groupsCut: false }],
  };
};

function View(): ReactElement | null {
  const value = useConnection();
  own = value.connection;
  if (value.gate.kind !== "ready") return null;
  return <RunsMoreFilters filter={runsFilterOf({})} choose={() => undefined} />;
}
const options = (id: string) =>
  [...host.querySelectorAll<HTMLOptionElement>(`${id} option`)].map(({ value }) => value);
const offered = () => ({
  models: options('[data-testid="runs-model"]'),
  keys: options("#runs-feedback-key-offered"),
});
const held = () => {
  let go = (): void => undefined;
  slow = new Promise<void>((resolve) => {
    go = resolve;
  });
  return go;
};

beforeEach(async () => {
  sent = [];
  slow = undefined;
  window.localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const path = url.pathname.replace("/studio/v1/", "");
      const key = (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "");
      sent.push(`${key} ${path}`);
      const [id, model, feedbackKey] = PEOPLE[key]!;
      const caller: StudioInfo["caller"] = { kind: "user", id, name: "Kim" };
      if (path === "info")
        return Response.json({
          protocol: "studio-protocol/1.0",
          supported: ["1.0"],
          project: { name: "Shop", source: "manifest" },
          server: { name: "omega serve", version: "1" },
          caller,
        });
      await slow;
      if (path === "entries") return Response.json({ entries: [] });
      if (path === "runs/cancel") return Response.json({ control: { result: { skipped: [] } } });
      return Response.json(analytics(model, feedbackKey, url.searchParams));
    }),
  );
  document.body.append(host);
  root = createRoot(host);
  connection = new StudioConnection(window.location.origin, "first");
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const open = async () => {
  await act(async () =>
    root.render(
      <ConnectionProvider connection={connection}>
        <View />
      </ConnectionProvider>,
    ),
  );
  await vi.waitFor(() => expect(connection.gate.kind).toBe("ready"));
};
/** The key of a link takes over with no refusal in between: the page is ready before and after. */
const benSignsIn = async () => {
  await act(async () => {
    await connection.useKey("second");
  });
  expect(connection.gate.kind).toBe("ready");
};
const shows = async (whose: { models: string[]; keys: string[] }) => {
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    expect(offered()).toEqual(whose);
  });
};
const ADA = { models: ["", "ada-model"], keys: ["ada-score"] };
const BEN = { models: ["", "ben-model"], keys: ["ben-score"] };

it("offers the next person their own models and feedback keys", async () => {
  await open();
  await shows(ADA);
  await benSignsIn();
  expect(JSON.stringify(offered())).not.toContain("ada");
  await shows(BEN);
});

it("never shows the next person what was still being read for the one before", async () => {
  const go = held();
  await open();
  await vi.waitFor(() => expect(sent.some((line) => /^first .*analytics/.test(line))).toBe(true));
  await benSignsIn();
  slow = undefined;
  await act(async () => {
    go();
    await Promise.resolve();
  });
  await shows(BEN);
});

it("stops no more runs for the one before once somebody else is there", async () => {
  await open();
  await shows(ADA);
  const go = held();
  const ids = Array.from({ length: 101 }, (_, index) => `run_${index}`);
  const stopping = own.call((api) => stopRuns(api, ids)).catch((error: unknown) => error);
  await vi.waitFor(() => expect(sent).toContain("first runs/cancel"));
  await benSignsIn();
  slow = undefined;
  await act(async () => {
    go();
    await stopping;
  });
  expect(sent.filter((line) => line.endsWith("runs/cancel"))).toEqual(["first runs/cancel"]);
});
