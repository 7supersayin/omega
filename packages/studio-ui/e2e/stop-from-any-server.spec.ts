// Stop on the page of one server ends a run that another server executes: two built `omega dev` in one project folder, so on one
// store, in a real browser. The runs start on A; the page and its buttons are B's. Function models only; no provider is called.
import { readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import type { StudioRunView } from "@omega/studio-protocol";
import {
  artifactsDir,
  e2eEngines,
  killAllDevServers,
  launchEngine,
  settledLook,
  startDev,
  watchedContext,
  workspace,
  type DevServer,
} from "./harness.js";
import { screenshotAsIs } from "./u2-support.js";

const ENTRY = `import { agent, agentStep, createOmega, defineWorkflow, InMemoryTraceSink, inputStep, workflowEdge } from "@omega/core";
import { functionModel } from "@omega/core/testing";
const model = functionModel({ id: "slow-work-function-deterministic", respond: async () => { await new Promise((resolve) => setTimeout(resolve, 600_000)); return "Done"; } });
export const workflow = defineWorkflow({ id: "slow-work", name: "slow-work", steps: [inputStep("input"), agentStep("work", agent({ id: "slow-worker", name: "Worker", model: model.id, instructions: "Work." }))], edges: [workflowEdge("input", "work")] });
export const app = createOmega({ providers: [model], trace: new InMemoryTraceSink() });
`;
let ws: Awaited<ReturnType<typeof workspace>>;
let a: DevServer;
let b: DevServer;
const statusOf = async (server: DevServer, id: string) =>
  ((await server.api(`/studio/v1/runs/${id}`)) as StudioRunView).status;
/** A run that A executes, seen by B. */
const start = async (): Promise<string> => {
  const answer = await fetch(`${a.url}/studio/v1/runs`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${a.token}`,
      "content-type": "application/json",
      prefer: "respond-async",
    },
    body: JSON.stringify({ entry: "slow-work", input: "Go" }),
  });
  const { id } = (await answer.json()) as StudioRunView;
  await expect.poll(() => statusOf(b, id), { timeout: 20_000 }).toBe("running");
  return id;
};

beforeAll(async () => {
  ws = await workspace("stop-from-any-server");
  const manifestPath = path.join(ws.project, "omega.studio.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { entries: object[] };
  writeFileSync(path.join(ws.project, "entries", "slow-work.ts"), ENTRY);
  manifest.entries.push({
    id: "slow-work",
    kind: "workflow",
    module: "./entries/slow-work.ts",
    export: "workflow",
    label: "slow-work",
  });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  a = await startDev(ws.project, ws.env);
  b = await startDev(ws.project, ws.env);
}, 120_000);
afterAll(async () => {
  killAllDevServers();
  if (ws !== undefined) await rm(ws.dir, { recursive: true, force: true });
});

const at = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);

describe.each(e2eEngines())("Stop on the page of another server in %s", (engine) => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await launchEngine(engine, ws.env);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  const open = async (hash: string) => {
    const watched = await watchedContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await watched.context.newPage();
    await page.goto(b.link, { waitUntil: "domcontentloaded" });
    await at(page, "entries-home").waitFor();
    await page.evaluate((to) => {
      location.hash = to;
    }, hash);
    const shot = async (state: string) => {
      await settledLook(page);
      await screenshotAsIs(
        page,
        engine,
        path.join(artifactsDir(), `stop-any-${engine}-${state}.png`),
        watched,
      );
    };
    return { watched, page, shot };
  };

  it("the Stop of one run says that it was pressed, and the run ends as stopped", async () => {
    const id = await start();
    const { watched, page, shot } = await open(`#/e/slow-work?run=${id}`);
    try {
      const button = page.locator('.composer [data-testid="run-action"]');
      await expect.poll(() => button.innerText()).toBe("Stop");
      // Every word the button shows from now on, however short.
      await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { seen: string[] }).seen = seen;
        const look = () => {
          const text = document.querySelector('.composer [data-testid="run-action"]')?.textContent;
          if (typeof text === "string" && seen.at(-1) !== text) seen.push(text);
        };
        new MutationObserver(look).observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        });
      });
      await button.click();
      await expect.poll(() => statusOf(a, id), { timeout: 10_000 }).toBe("cancelled");
      await at(page, "run-submit").waitFor();
      expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toContain(
        "Stopping…",
      );
      expect(await at(page, "run-problem").count()).toBe(0);
      await shot("one");
      expect([watched.errors, watched.violations, watched.elsewhere]).toEqual([[], [], []]);
    } finally {
      await watched.context.close();
    }
  }, 90_000);

  it("the ticked runs of the runs list are stopped where they execute", async () => {
    const going = [await start(), await start(), await start()];
    const { watched, page, shot } = await open("#/runs?status=running");
    try {
      await expect.poll(() => at(page, "runs-row").count()).toBe(3);
      await at(page, "runs-select-all").click();
      await at(page, "runs-stop").click();
      await at(page, "runs-stop-confirm").click();
      await expect
        .poll(() => at(page, "runs-notice").innerText(), { timeout: 10_000 })
        .toBe("Stopped 3 runs.");
      expect(await Promise.all(going.map((id) => statusOf(a, id)))).toEqual(
        going.map(() => "cancelled"),
      );
      await shot("list");
      expect([watched.errors, watched.violations, watched.elsewhere]).toEqual([[], [], []]);
    } finally {
      await watched.context.close();
    }
  }, 90_000);
});
