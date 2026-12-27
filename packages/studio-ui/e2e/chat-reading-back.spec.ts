// Reading back in a chat: the message that the text on screen answers stands in one row at the top and a click goes to it; a row
// at the bottom says how much is newer, and a click or Esc goes there. At the newest line, and beside a short chat, neither is.
import { rm } from "node:fs/promises";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  e2eEngines,
  launchEngine,
  startDev,
  watchedContext,
  workspace,
  type DevServer,
  type EngineName,
} from "./harness.js";

const SAID = ["why is it slow?", "make the first change", "and the other two?", "what is left?"];

describe.each(e2eEngines())("reading back in a chat, in %s", (engine: EngineName) => {
  let ws: Awaited<ReturnType<typeof workspace>>;
  let dev: DevServer;
  let browser: Browser;
  let chat = "";

  beforeAll(async () => {
    ws = await workspace("chat-reading-back");
    dev = await startDev(ws.project, ws.env);
    browser = await launchEngine(engine, ws.env);
  }, 120_000);
  afterAll(async () => {
    dev?.child.kill("SIGKILL");
    await browser?.close();
    if (ws !== undefined) await rm(ws.dir, { recursive: true, force: true });
  });

  const atTheEnd = (page: Page) =>
    page
      .getByTestId("chat-transcript")
      .evaluate((at) => at.scrollHeight - at.scrollTop - at.clientHeight < 32);
  const top = (page: Page) =>
    page.getByTestId("chat-transcript").evaluate((at) => at.getBoundingClientRect().top);

  it.each([
    [1280, 560],
    [390, 620],
  ])(
    "keeps the message at the top and the way to the newest line, at %i x %i",
    async (width, height) => {
      const watched = await watchedContext(browser, { viewport: { width, height } });
      const page = await watched.context.newPage();
      const [stuck, newer] = [page.getByTestId("chat-stuck"), page.getByTestId("chat-newer")];
      const box = page.getByTestId("chat-input");
      await page.goto(dev.link);
      await page.waitForSelector('[data-testid="studio"][data-gate="ready"]');
      if (chat === "") {
        await page.evaluate(() => {
          window.location.hash = "#/e/support";
        });
        for (const [index, words] of SAID.entries()) {
          await box.fill(words);
          await box.press("Enter");
          await page
            .locator('[data-role="agent"][data-status="succeeded"]')
            .nth(index)
            .waitFor({ timeout: 30_000 });
          if (index === 0) expect(await stuck.count(), "a chat that fits").toBe(0);
        }
        chat = await page.evaluate(() => window.location.hash);
      } else {
        await page.evaluate((hash) => {
          window.location.hash = hash;
        }, chat);
        await page.getByText(SAID.at(-1)!, { exact: true }).last().waitFor();
      }
      await expect.poll(() => atTheEnd(page)).toBe(true);
      await expect.poll(() => newer.count(), { message: "at the newest line" }).toBe(0);

      // Back to where the second message has just left the window: its answer is what one reads.
      await page.getByTestId("chat-transcript").hover();
      const second = page.locator('[data-role="user"]').nth(1).getByTestId("chat-text");
      for (let turn = 0; turn < 40; turn += 1) {
        const { y, height: high } = (await second.boundingBox())!;
        if (y + high > (await top(page)) - 30) break;
        await page.mouse.wheel(0, -20);
        await page.waitForTimeout(40);
      }
      await expect.poll(() => stuck.locator(".chat-stuck-words").innerText()).toBe(SAID[1]);
      expect(await newer.innerText()).toMatch(/^\d+ newer lines below/);
      // One row, at the very top, over the text: it takes no room and nothing moves for it.
      const row = (await stuck.boundingBox())!;
      expect(Math.round(row.y - (await top(page)))).toBe(0);
      expect(row.height).toBeLessThanOrEqual(38);

      await box.focus();
      await stuck.click();
      await expect
        .poll(async () => (await second.boundingBox())!.y - (await top(page)))
        .toBeGreaterThan(30);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
        "chat-input",
      );
      await page.keyboard.press("Escape");
      await expect.poll(() => atTheEnd(page)).toBe(true);
      await expect.poll(() => newer.count()).toBe(0);

      await page.getByTestId("chat-transcript").hover();
      await page.mouse.wheel(0, -200);
      await newer.click();
      await expect.poll(() => atTheEnd(page)).toBe(true);
      expect(watched.errors).toEqual([]);
      expect(watched.violations).toEqual([]);
      await watched.context.close();
    },
    120_000,
  );
});
