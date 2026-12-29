// A step gives a list of two doors, each with a key of the project's env, end to end against the BUILT `omega dev`: who takes the first
// one out in "Edit output and fork" is asked for the key, and who changes the doors or turns the list round has each with its own.
import { readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { waitForRunStatus } from "../src/testing/page-objects.js";
import {
  type DevServer,
  e2eEngines,
  killAllDevServers,
  launchEngine,
  startDev,
  watchedContext,
  workspace,
} from "./harness.js";
import { clickStepRow } from "./u2-support.js";

const runIdOf = (page: Page) => /run=([^&]+)/u.exec(page.url())?.[1];

const MAIN = "main-7f3a-for-tests";
const SIDE = "side-20d4-for-tests";
const HOUSE = `import { createOmega, defineWorkflow, InMemoryTraceSink, inputStep, tool, toolStep, workflowEdge } from "@omega/core";
const env = (name: string) => process.env[name.toUpperCase() + "_KEY"] ?? "";
const load = tool({
  name: "load_doors", description: "Loads the doors.", inputSchema: { type: "object" }, annotations: { readOnly: true },
  execute: async () => ({ doors: ["main", "side"].map((name) => ({ name, key: env(name) })) })
});
const open = tool({
  name: "open_first", description: "Opens the first door.", inputSchema: { type: "object" }, annotations: { readOnly: true },
  execute: async ({ content: { doors: [door] } }: { content: { doors: { name: string; key: string }[] } }) => door!.name + (door!.key === env(door!.name) ? " opened" : " stayed shut")
});
export const workflow = defineWorkflow({
  id: "state-edit", name: "House",
  steps: [inputStep("input"), toolStep("load", load), toolStep("open", open)],
  edges: [workflowEdge("input", "load"), workflowEdge("load", "open")]
});
export const app = createOmega({ trace: new InMemoryTraceSink() });
`;

describe.each(e2eEngines())(
  "a hidden value in a forked step's list in %s (built omega dev)",
  (engine) => {
    let ws: Awaited<ReturnType<typeof workspace>>;
    let dev: DevServer;
    let browser: Browser;
    beforeAll(async () => {
      ws = await workspace(`fork-hidden-${engine}`);
      writeFileSync(path.join(ws.project, "entries", "state-edit.ts"), HOUSE);
      const manifest = path.join(ws.project, "omega.studio.json");
      const project = JSON.parse(readFileSync(manifest, "utf8")) as { entries: { id: string }[] };
      writeFileSync(
        manifest,
        JSON.stringify({
          ...project,
          entries: project.entries
            .filter((entry) => entry.id === "state-edit")
            .map((entry) => ({ ...entry, env: { MAIN_KEY: MAIN, SIDE_KEY: SIDE } })),
        }),
      );
      dev = await startDev(ws.project, ws.env);
      browser = await launchEngine(engine, ws.env);
    }, 120_000);
    afterAll(async () => {
      killAllDevServers();
      await browser?.close();
      if (ws !== undefined) await rm(ws.dir, { recursive: true, force: true });
    });

    it("is asked for when an entry is gone, and stays with its own entry when the list is turned round", async () => {
      const watched = await watchedContext(browser, { viewport: { width: 1440, height: 900 } });
      try {
        const page = await watched.context.newPage();
        page.setDefaultTimeout(30_000);
        await page.goto(dev.link);
        await page.waitForSelector('[data-testid="entries-home"]');
        await page.evaluate(() => {
          window.location.hash = "#/e/state-edit";
        });
        await page.getByTestId("composer-message").fill("Open the first door.");
        await page.keyboard.press("Enter");
        await waitForRunStatus(page, "succeeded");
        const parent = runIdOf(page)!;
        await clickStepRow(page, parent, "load");
        await page.getByTestId("node-fork-edit").click();
        const asJson = page.getByTestId("fork-as-json");
        await page.waitForSelector('[data-testid="fork-panel"] .fork-stage');
        if ((await asJson.count()) > 0) await asJson.click();
        await page.waitForSelector('[data-testid="fork-editor"][data-state="ready"]');
        const shown = JSON.parse(await page.locator(".cm-content").innerText());
        expect(shown.content.doors).toEqual([
          { name: "main", key: "[redacted]" },
          { name: "side", key: "[redacted]" },
        ]);
        const edit = async (doors: object[]) => {
          await page.locator(".cm-content").click();
          await page.keyboard.press("ControlOrMeta+a");
          await page.keyboard.press("Backspace");
          await page.keyboard.insertText(JSON.stringify({ ...shown, content: { doors } }));
          await page.getByTestId("fork-preview").click();
        };
        await edit([shown.content.doors[1], shown.content.doors[1]]);
        await expect
          .poll(() => page.getByTestId("fork-panel").innerText(), { timeout: 15_000 })
          .toContain(
            'Entry "side": load.content.doors.0.key holds [redacted], and it is not clear which value it stands',
          );
        expect(await page.getByTestId("fork-confirm").count()).toBe(0);
        for (const doors of [
          [shown.content.doors[1]],
          shown.content.doors.map((door: object) => ({ ...door, note: "new" })),
        ]) {
          await edit(doors);
          await page.getByTestId("fork-confirm").waitFor();
        }
        await edit([shown.content.doors[1], shown.content.doors[0]]);
        await page.getByTestId("fork-confirm").click();
        await expect.poll(() => runIdOf(page), { timeout: 15_000 }).not.toBe(parent);
        await waitForRunStatus(page, "succeeded");
        const view = JSON.stringify(await dev.api(`/studio/v1/runs/${runIdOf(page)!}`));
        expect(view).toContain("side opened");
        expect(view).not.toMatch(/(?:main|side)-\\w+-for-tests/u);
        // The refused preview is the one request that failed.
        expect(watched.errors.filter((line) => !line.includes("422"))).toEqual([]);
      } finally {
        await watched.context.close();
      }
    }, 120_000);
  },
);
