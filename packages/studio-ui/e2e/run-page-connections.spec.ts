// The connections the page of a running run holds, in a real browser against the built omega dev. A browser keeps at most six to one
// server and an open stream holds one: with six streams open, Stop and every read waited for ever. A page holds three (omega dev's
// events, the project's changes, the run), and a second tab of the same browser shares the changes. Function models only.
import { readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContext, Page, Request } from "playwright";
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
let server: DevServer;
const statusOf = async (id: string) =>
  ((await server.api(`/studio/v1/runs/${id}`)) as StudioRunView).status;
const start = async (options: object = {}): Promise<string> => {
  const answer = await fetch(`${server.url}/studio/v1/runs`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${server.token}`,
      "content-type": "application/json",
      prefer: "respond-async",
    },
    body: JSON.stringify({ entry: "slow-work", input: "Go", ...options }),
  });
  const { id } = (await answer.json()) as StudioRunView;
  await expect.poll(() => statusOf(id), { timeout: 20_000 }).toBe("running");
  return id;
};

beforeAll(async () => {
  ws = await workspace("run-page-connections");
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
  server = await startDev(ws.project, ws.env);
}, 120_000);
afterAll(async () => {
  killAllDevServers();
  if (ws !== undefined) await rm(ws.dir, { recursive: true, force: true });
});

const at = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);
const stopButton = (page: Page) => page.locator('.composer [data-testid="run-action"]');

/** A page on `hash`, and the streams it has open. */
async function tab(context: BrowserContext, hash: string) {
  const page = await context.newPage();
  const open = new Set<Request>();
  page.on("request", (request) => {
    if (/\/stream(?:\?|$)/.test(request.url())) open.add(request);
  });
  const over = (request: Request) => {
    open.delete(request);
  };
  page.on("requestfinished", over);
  page.on("requestfailed", over);
  await page.goto(server.link, { waitUntil: "domcontentloaded" });
  await at(page, "entries-home").waitFor();
  await page.evaluate((to) => {
    location.hash = to;
  }, hash);
  const streams = () =>
    [...open]
      .map((request) =>
        new URL(request.url()).pathname.replace(/^.*\/v1\//, "").replace(/runs\/[^/]+/, "run"),
      )
      .sort();
  return { page, streams };
}
/** Whatever the page still opens once the run is shown has been opened. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 1_500));

describe.each(e2eEngines())("the page of a running run in %s", (engine) => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await launchEngine(engine, ws.env);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  const inContext = async (
    body: (watched: Awaited<ReturnType<typeof watchedContext>>) => Promise<void>,
  ) => {
    const watched = await watchedContext(browser, { viewport: { width: 1440, height: 900 } });
    try {
      await body(watched);
      expect([watched.errors, watched.violations, watched.elsewhere]).toEqual([[], [], []]);
    } finally {
      await watched.context.close();
    }
  };
  /** Presses Stop and says how long the run went on. */
  const stop = async (page: Page, id: string) => {
    const from = Date.now();
    await stopButton(page).click();
    await expect.poll(() => statusOf(id), { timeout: 5_000 }).toBe("cancelled");
    await at(page, "run-submit").waitFor();
    return Date.now() - from;
  };

  it(
    "opened by its address: three streams, and Stop is answered",
    () =>
      inContext(async ({ context }) => {
        const id = await start();
        const { page, streams } = await tab(context, `#/e/slow-work?run=${id}`);
        await expect.poll(() => stopButton(page).innerText()).toBe("Stop");
        await quiet();
        expect(streams()).toEqual(["changes/stream", "dev/stream", "run/stream"]);
        expect(await stop(page, id)).toBeLessThan(3_000);
      }),
    60_000,
  );

  it(
    "started on the page: no more than three, and Stop is answered",
    () =>
      inContext(async ({ context }) => {
        const { page, streams } = await tab(context, "#/e/slow-work");
        await at(page, "run-submit").waitFor();
        await page.locator(".composer textarea").first().fill('"Go"');
        await at(page, "run-submit").click();
        await expect.poll(() => stopButton(page).innerText(), { timeout: 20_000 }).toBe("Stop");
        await quiet();
        expect(streams()).toEqual(["changes/stream", "dev/stream", "run/stream"]);
        const id = /run=([^&]+)/.exec(await page.evaluate(() => location.hash))![1]!;
        expect(await stop(page, id)).toBeLessThan(3_000);
      }),
    60_000,
  );

  it(
    "in two tabs, each with a running run: Stop is answered in both",
    () =>
      inContext(async ({ context }) => {
        const ids = [await start(), await start()];
        const one = await tab(context, `#/e/slow-work?run=${ids[0]}`);
        await expect.poll(() => stopButton(one.page).innerText()).toBe("Stop");
        const two = await tab(context, `#/e/slow-work?run=${ids[1]}`);
        await expect.poll(() => stopButton(two.page).innerText()).toBe("Stop");
        await quiet();
        expect(one.streams().length + two.streams().length).toBeLessThanOrEqual(5);
        expect(await stop(two.page, ids[1]!)).toBeLessThan(3_000);
        expect(await stop(one.page, ids[0]!)).toBeLessThan(3_000);
      }),
    60_000,
  );

  it(
    "a run that ends with its last reader goes on while the page is open, whatever is opened on it, and ends with the page",
    () =>
      inContext(async ({ context }) => {
        const id = await start({ onDisconnect: "cancel" });
        const { page, streams } = await tab(context, `#/e/slow-work?run=${id}`);
        await expect.poll(() => stopButton(page).innerText()).toBe("Stop");
        await quiet();
        // Each step picked is one more that follows the run from an earlier event.
        for (const step of ["input", "work", "input", "work"]) {
          await page.locator(`[data-node-id="${step}"][data-testid="studio-node"]`).click();
          await page.locator(`[data-testid="step-view"][data-node-id="${step}"]`).waitFor();
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        expect(await statusOf(id)).toBe("running");
        expect(streams()).toEqual(["changes/stream", "dev/stream", "run/stream"]);
        await page.close();
        await expect.poll(() => statusOf(id), { timeout: 10_000 }).toBe("cancelled");
      }),
    60_000,
  );

  it(
    "says that Stop was pressed, and after a while that nothing has come back",
    () =>
      inContext(async (watched) => {
        const id = await start();
        const { page } = await tab(watched.context, `#/e/slow-work?run=${id}`);
        await expect.poll(() => stopButton(page).innerText()).toBe("Stop");
        let answer!: () => void;
        const held = new Promise<void>((resolve) => {
          answer = resolve;
        });
        await page.route("**/cancel", async (route) => {
          await held;
          await route.continue();
        });
        await stopButton(page).click();
        await expect.poll(() => stopButton(page).innerText()).toBe("Stopping…");
        expect(await at(page, "run-stop-quiet").count()).toBe(0);
        await expect
          .poll(() => at(page, "run-stop-quiet").allInnerTexts(), { timeout: 8_000 })
          .toEqual(["The server has not answered yet. This turn may still be running."]);
        await settledLook(page);
        await screenshotAsIs(
          page,
          engine,
          path.join(artifactsDir(), `stop-quiet-${engine}.png`),
          watched,
        );
        answer();
        await expect.poll(() => statusOf(id), { timeout: 5_000 }).toBe("cancelled");
        await at(page, "run-submit").waitFor();
        expect(await at(page, "run-stop-quiet").count()).toBe(0);
      }),
    60_000,
  );
  it(
    "two tabs with running runs plus a third tab on Home: dev stream is shared and Stop answers in both",
    () =>
      inContext(async ({ context }) => {
        const ids = [await start(), await start()];
        const one = await tab(context, `#/e/slow-work?run=${ids[0]}`);
        await expect.poll(() => stopButton(one.page).innerText()).toBe("Stop");
        const two = await tab(context, `#/e/slow-work?run=${ids[1]}`);
        await expect.poll(() => stopButton(two.page).innerText()).toBe("Stop");
        const home = await tab(context, "#/");
        await quiet();
        expect(
          one.streams().length + two.streams().length + home.streams().length,
        ).toBeLessThanOrEqual(4);
        expect(await stop(two.page, ids[1]!)).toBeLessThan(3_000);
        expect(await stop(one.page, ids[0]!)).toBeLessThan(3_000);
      }),
    60_000,
  );
});
