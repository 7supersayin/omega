/**
 * The chat's rule for one step: it adds reasons to ask, takes none away, and is read anew for each step. Without a rule
 * the browser asks as it does for every program that uses the package.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, expect, it } from "vitest";
import * as api from "./index.js";
import { browserTargetFacts, type BrowserTargetFacts } from "./consequential-action.js";
import { Control, Form } from "./consequential-fixture.test-support.js";

type Rule = (facts: BrowserTargetFacts, mode: string) => string | undefined;
const STEP_RULE = Symbol.for("omega.browser-tools.step-rule");
const ends: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0)) await end();
});

function browserWith(
  elements: Readonly<Record<string, Control>>,
  focus: Control | { readonly tagName: string } | null = null,
) {
  const dir = mkdtempSync(join(tmpdir(), "step-rule-"));
  const asked: string[] = [];
  let says = true;
  const provider = api.createOmegaPlaywrightBrowserToolsProvider({
    screenshot: false,
    stateDirectory: dir,
    confirmConsequential: async ({ reason }) => {
      asked.push(reason);
      return says;
    },
  } as api.OmegaBrowserToolsProviderOptions);
  ends.push(async () => {
    await provider.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });
  const acts: string[] = [];
  const document = { body: {}, activeElement: focus, elementFromPoint: () => null };
  const locator = (selector: string) => {
    const one: Record<string, unknown> = {
      filter: () => one,
      count: async () => (elements[selector] === undefined ? 0 : 1),
      isVisible: async () => true,
      evaluate: async (fn: (element: unknown) => unknown) =>
        fn === (browserTargetFacts as unknown) ? fn(elements[selector]) : undefined,
      click: async () => acts.push(`click ${selector}`),
      innerText: async () => "fixture",
      ariaSnapshot: async () => "- document",
    };
    return one;
  };
  const page = Object.assign(new EventEmitter(), {
    url: () => "https://a.example/",
    title: async () => "fixture",
    isClosed: () => false,
    locator,
    evaluate: async (source: unknown) =>
      typeof source === "string"
        ? new Function("document", `return ${source}`)(document)
        : { items: [], total: 0, truncated: false, visibleTotal: 0, visibleTruncated: false },
    bringToFront: async () => undefined,
    mainFrame: () => ({}),
    keyboard: { press: async (key: string) => acts.push(`key ${key}`) },
  });
  const context = Object.assign(new EventEmitter(), {
    pages: () => [page],
    newPage: async () => page,
    addInitScript: async () => undefined,
    close: async () => undefined,
    newCDPSession: async () => ({
      send: async () => ({ targetInfo: { targetId: "fixture" } }),
      detach: async () => undefined,
    }),
  });
  const browser = Object.assign(new EventEmitter(), {
    contexts: () => [context],
    close: async () => undefined,
    isConnected: () => true,
    version: () => "140.0",
  });
  Object.assign(provider, { page, context, browser });
  return {
    provider,
    asked,
    acts,
    refuse: () => (says = false),
    follow: (rule: () => Rule | undefined) =>
      (provider as unknown as Record<symbol, (rule: () => Rule | undefined) => void>)[STEP_RULE]!(
        rule,
      ),
  };
}
const button = (name: string, form?: Form) => new Control("button", {}, name, form);

it("a click asks for the rule's reason too, and a no does nothing", async () => {
  const { provider, asked, acts, follow, refuse } = browserWith({ "#a": button("Publish") });
  await provider.click({ selector: "#a" });
  expect(asked).toEqual([]);
  follow(() => (facts, mode) => `${mode}: ${facts.name}`);
  await provider.click({ selector: "#a" });
  expect(asked).toEqual(["control: Publish"]);
  refuse();
  await expect(provider.click({ selector: "#a" })).rejects.toThrow(/was not approved/u);
  expect(acts).toEqual(["click #a", "click #a"]);
});

it("is read anew for each step, and none is as before", async () => {
  let rule: Rule | undefined = () => "asks";
  const { provider, asked, follow } = browserWith({ "#a": button("Next") });
  follow(() => rule);
  await provider.click({ selector: "#a" });
  rule = undefined;
  await provider.click({ selector: "#a" });
  expect(asked).toEqual(["asks"]);
});

it("takes no reason of the browser's own away", async () => {
  const { provider, asked, follow } = browserWith({
    "#pay": button("Pay now"),
    "#go": button("Continue", new Form()),
  });
  follow(() => () => undefined);
  await provider.click({ selector: "#pay" });
  await provider.click({ selector: "#go" });
  expect(asked).toEqual(['name matches "pay"', "submit control"]);
});

it("with a rule every key asks while the focus lies in a frame, without one only Enter and Space", async () => {
  const { provider, asked, acts, follow } = browserWith({}, { tagName: "IFRAME" });
  await provider.pressKey({ key: "Tab" });
  expect(asked).toEqual([]);
  follow(() => () => undefined);
  for (const key of ["Tab", "z", "Enter"]) await provider.pressKey({ key });
  expect(asked).toEqual(Array.from({ length: 3 }, () => "target could not be checked"));
  expect(acts).toEqual(["key Tab", "key Tab", "key z", "key Enter"]);
});

it("a key on the page itself does not ask, and no rule can make a plain key do so", async () => {
  const { provider, asked, follow } = browserWith({}, button("Next"));
  follow(() => () => "asks");
  await provider.pressKey({ key: "Tab" });
  expect(asked).toEqual([]);
  await provider.pressKey({ key: "Enter" });
  expect(asked).toEqual(["asks"]);
});
