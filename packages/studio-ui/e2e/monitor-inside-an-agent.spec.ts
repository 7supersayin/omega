// Monitor inside an agent, at every width and in every engine (most phones are WebKit), end to end against the BUILT `omega dev` on the
// Studio fixture project (keyless function models, deterministic). Below 600 px the header's buttons leave an agent's row, and Monitor is
// an item of the ☰ menu there; from 600 px its button stands in the row and the menu does not list it a second time. On the phone the
// page is touched, as a person does, and held as one: a touch screen, and a phone's viewport where the engine has it (not Firefox).

import path from "node:path";
import { rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import {
  artifactsDir,
  e2eEngines,
  killAllDevServers,
  launchEngine,
  startDev,
  watchedContext,
  workspace,
  type DevServer,
} from "./harness.js";
import { screenshotAsIs } from "./u2-support.js";

describe.each(e2eEngines())("Monitor inside an agent in %s", (engine) => {
  let ws: Awaited<ReturnType<typeof workspace>>;
  let dev: DevServer;
  let browser: Browser;

  beforeAll(async () => {
    ws = await workspace(`monitor-inside-an-agent-${engine}`);
    dev = await startDev(ws.project, {
      ...ws.env,
      OMEGA_STUDIO_FIXTURE_OUT: path.join(ws.dir, "outbox"),
    });
    browser = await launchEngine(engine, ws.env);
  }, 120_000);

  afterAll(async () => {
    killAllDevServers();
    await browser?.close();
    if (ws !== undefined) await rm(ws.dir, { recursive: true, force: true });
  });

  it.each([
    { width: 1280, height: 800, touch: false },
    { width: 800, height: 900, touch: false },
    { width: 390, height: 844, touch: true },
    { width: 320, height: 568, touch: true },
  ])(
    "at $width px it opens from its button or, where that is not drawn, from the menu",
    async ({ width, height, touch }) => {
      const watched = await watchedContext(browser, {
        viewport: { width, height },
        ...(touch ? { hasTouch: true, ...(engine === "firefox" ? {} : { isMobile: true }) } : {}),
      });
      const page = await watched.context.newPage();
      await page.goto(dev.link);
      await page.waitForSelector('[data-testid="studio"][data-gate="ready"]');
      await page.evaluate(() => {
        window.location.hash = "#/e/support-tools";
      });
      await page.waitForSelector('[data-testid="story"]');
      const press = (id: string) => {
        const control = page.locator(`[data-testid="${id}"]`);
        return touch ? control.tap() : control.click();
      };
      const shot = (what: string) =>
        path.join(artifactsDir(), `monitor-${what}-${String(width)}-${engine}.png`);
      const row = page.locator('[data-testid="monitor-open"]');
      const menu = page.locator('[data-testid="header-menu"]');
      const item = page.locator('[data-testid="header-menu-monitor"]');
      await row.waitFor({ state: "attached" });
      expect(await row.isVisible()).toBe(!touch);
      if (await menu.isVisible()) await press("header-menu");
      // One way at every width.
      expect(await item.isVisible()).toBe(touch);
      if (touch) {
        const box = (await item.boundingBox())!;
        expect(box.height, "high enough for a finger").toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
      await screenshotAsIs(page, engine, shot("way"), watched);
      if (!touch && (await menu.isVisible())) await page.keyboard.press("Escape");
      await press(touch ? "header-menu-monitor" : "monitor-open");
      const sheet = page.locator('[data-testid="monitor-sheet"]');
      await sheet.waitFor();
      await screenshotAsIs(page, engine, shot("sheet"), watched);
      if (touch) {
        expect(await menu.getAttribute("aria-expanded")).toBe("false");
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(wide, "nothing runs past the side of the phone").toBeLessThanOrEqual(width);
        // A phone has no Escape key: Close is the way back.
        await sheet
          .getByRole("button", { name: /^Close/ })
          .first()
          .tap();
      } else await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      await expect
        .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid")))
        .toBe(touch ? "header-menu" : "monitor-open");
      expect(watched.elsewhere, "non-loopback requests").toEqual([]);
      expect(watched.errors, "page errors").toEqual([]);
      await watched.context.close();
    },
    60_000,
  );
});
