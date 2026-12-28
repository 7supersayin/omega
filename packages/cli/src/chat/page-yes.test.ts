/** One yes for the steps on a site in Omega's browser: what it covers, and what asks all the same. No browser and no model here. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  LocalSandbox,
  withBuiltInToolIdentity,
  type JsonObject,
  type ToolApprovalRequest,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { setManagedSettingsSystemPathForTests } from "./managed-settings.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import type { StepRule } from "./sends-or-deletes.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

let root: string;
let answers: SessionToolApprovals;
let at: string;
let isTrusted: boolean;
let reason: string;
/** What the person does with the next card. */
let says: "session" | "once" | "no";
let whileOpen: () => void;
const cards: ChatConfirmRequest[] = [];
let calls = 0;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-site-")));
  answers = new SessionToolApprovals();
  answers.facts.seenBy({ currentUrl: () => at });
  at = "https://shop.example/cart";
  isTrusted = true;
  reason = "x";
  says = "session";
  whileOpen = () => undefined;
  cards.length = 0;
});
afterEach(() => {
  setManagedSettingsSystemPathForTests(undefined);
  rmSync(root, { recursive: true, force: true });
});

interface Done {
  readonly asked: boolean;
  readonly approved: boolean;
  readonly card: ChatConfirmRequest | undefined;
  readonly why: string;
}
async function step(
  tool = "browser_click",
  args: JsonObject = { text: "Next" },
  before: readonly string[] = [],
): Promise<Done> {
  const id = `c${(calls += 1)}`;
  answers.facts.noteReply([
    ...before.map((name, n) => ({ id: `${id}-${n}`, name, arguments: {} })),
    { id, name: tool, arguments: args },
  ]);
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: answers,
      env: {},
      confirm: async (card: ChatConfirmRequest) => {
        cards.push(card);
        whileOpen();
        if (says === "session" && card.grants?.includes("session") === true)
          void card.onApprovalScope?.("session");
        return says !== "no";
      },
    } as unknown as Parameters<typeof makeChatApproveTool>[0],
    true,
    new LocalSandbox(chatSandboxPolicy(root, { confineShell: "off" })),
    false,
    () => [],
    undefined,
    true,
    () => "default",
    () => [],
    () => isTrusted,
  );
  const many = cards.length;
  const annotations = withBuiltInToolIdentity(tool, {
    readOnly: false,
    destructive: true,
    openWorld: true,
    risk: "high",
  });
  const request = { id: "r", callId: id, toolName: tool, arguments: args, reason, annotations };
  const decision = await approve(request as unknown as ToolApprovalRequest);
  const { approved, reason: why = "" } = decision as { approved: boolean; reason?: string };
  for (const name of [...before.map((_, n) => `${id}-${n}`), id])
    answers.facts.noteResult("browser_click", true, { url: at, title: "" }, name);
  return {
    asked: cards.length > many,
    approved,
    card: cards.length > many ? cards.at(-1) : undefined,
    why,
  };
}
/** Something of the person's comes into the chat. */
const readsFile = (): void => answers.facts.noteResult("file_read", true, "the plan of Anna", "f");
const FORM = { fields: [{ label: "Name", type: "text", value: "Jane Doe" }] };

describe("a yes for the site", () => {
  it("stands on the card by the name of the site, and covers its clicks, keys, choices and texts", async () => {
    const { card } = await step();
    expect(card!.grants).toEqual(["session"]);
    expect(card!.yes).toMatchObject({
      title: "click “Next” on shop.example",
      again: "don't ask again for clicks, keys and texts on shop.example until you close Omega",
      brief: "clicks, keys and texts on shop.example",
    });
    at = "https://shop.example/another/page?x=1#y";
    for (const [tool, args] of [
      ["browser_click", { text: "Other" }],
      ["browser_type", { label: "Name", text: "Jane Doe" }],
      ["browser_fill_form", FORM],
      ["browser_press_key", { key: "Enter" }],
      ["browser_press_key", { key: "j" }],
      ["browser_select", { selector: "#plan", value: "pro" }],
      ["browser_click", { ref: "s12_e5" }],
    ] as const)
      expect(await step(tool, args), `${tool} ${JSON.stringify(args)}`).toMatchObject({
        asked: false,
        approved: true,
        why: "Session approval matched clicks, keys and texts on shop.example.",
      });
    expect(answers.allowed).toEqual(["the browser (clicks, keys and texts on shop.example)"]);
  });

  it.each([
    "http://shop.example/",
    "https://shop.example:8443/",
    "https://www.shop.example/",
    "https://shop.example.evil.example/",
    "https://evil.example/shop.example",
    "about:blank",
    "",
  ])("%s asks", async (other) => {
    await step();
    at = other;
    says = "once";
    expect((await step()).asked).toBe(true);
  });

  it("a plain yes is for this one step, and a no for none", async () => {
    says = "once";
    expect(await step()).toMatchObject({ asked: true, approved: true });
    says = "no";
    expect(await step()).toMatchObject({ asked: true, approved: false });
    expect((await step()).asked).toBe(true);
    expect(answers.allowed).toEqual([]);
  });

  it.each([
    ["an address", "browser_navigate", { action: "back" }],
    ["a file that goes up", "browser_upload_file", { selector: "#f", attachmentIds: ["a"] }],
    ["a tab that closes", "browser_close_tab", { tabId: "1" }],
    ["a record", "browser_read_record", { selector: "#r" }],
    ["a place on the screen", "browser_click", { x: 10, y: 20 }],
    ["something in a frame", "browser_click", { ref: "s3_f1e7" }],
    [
      "a field in a frame",
      "browser_fill_form",
      { fields: [{ ref: "f2e1", type: "text", value: "a" }] },
    ],
    ["a button in a frame", "browser_fill_form", { ...FORM, submit: { ref: "s1_f2e1" } }],
    ["an end in a frame", "browser_drag", { source: { text: "a" }, target: { ref: "s1_f2e1" } }],
    ["what was copied", "browser_press_key", { key: "Control+V" }],
    ["what was copied, on a Mac", "browser_press_key", { key: "Meta+v" }],
    ["what was copied, another way", "browser_press_key", { key: "Shift+Insert" }],
    ["a hidden sign", "browser_type", { label: "Name", text: "a\u202eb" }],
    ["a key", "browser_type", { label: "Name", text: `ghp_${"aB3".repeat(12)}` }],
    ["dragging", "browser_drag", { source: { text: "a" }, target: { text: "b" } }],
  ])("%s asks each time and offers no more", async (_, tool, args) => {
    await step();
    for (const round of [1, 2]) {
      const { asked, card } = await step(tool, args);
      expect(asked, String(round)).toBe(true);
      expect(card!.grants).toEqual([]);
    }
  });

  it("asks while another step of the same reply can still lead elsewhere", async () => {
    await step();
    const { asked, card } = await step("browser_click", { text: "Next" }, ["browser_open"]);
    expect(asked).toBe(true);
    expect(card!.grants).toEqual([]);
  });

  it("asks when the chat has read a page together with private data", async () => {
    await step();
    reason = "trifecta_egress: this turn read untrusted source page and sensitive source .env; x";
    const { asked, card } = await step();
    expect(asked).toBe(true);
    expect(card!.grants).toEqual([]);
  });

  it("is not offered and does not count in a folder that is not trusted", async () => {
    await step();
    isTrusted = false;
    const { asked, card } = await step();
    expect(asked).toBe(true);
    expect(card!.grants).toEqual([]);
  });

  it("does not stand above a rule that asks", async () => {
    await step();
    const file = path.join(root, "managed-settings.json");
    writeFileSync(file, JSON.stringify({ tools: { ask: ["browser_click"] } }));
    setManagedSettingsSystemPathForTests(file);
    for (const round of [1, 2]) expect((await step()).asked, String(round)).toBe(true);
    setManagedSettingsSystemPathForTests(undefined);
    expect((await step()).asked).toBe(false);
  });

  it("ends with the chat", async () => {
    await step();
    answers.clear();
    answers.facts.seenBy({ currentUrl: () => at });
    expect((await step()).asked).toBe(true);
  });

  it("can be taken back by its name", async () => {
    await step();
    for (const named of answers.tools) answers.endCalls(named);
    expect((await step()).asked).toBe(true);
  });
});

describe("after something of the person's was read", () => {
  it("a text that they did not type asks on a site elsewhere, and clicks go on", async () => {
    answers.facts.noteTyped("write to Müller GmbH, Bahnhofstr. 5");
    await step();
    readsFile();
    says = "once";
    for (const [tool, args] of [
      ["browser_type", { label: "Name", text: "the plan of Anna" }],
      ["browser_fill_form", FORM],
      ["browser_press_key", { key: "j" }],
      ["browser_type", { label: "Name", text: "is" }],
    ] as const) {
      const { asked, card } = await step(tool, args);
      expect(asked, JSON.stringify(args)).toBe(true);
      expect(card!.grants).toEqual([]);
      expect(card!.yes!.because).toBe(
        "it has read something elsewhere, and you did not type this yourself",
      );
    }
    for (const [tool, args] of [
      ["browser_type", { label: "Name", text: "Müller GmbH" }],
      ["browser_press_key", { key: "Tab" }],
      ["browser_click", { text: "Next" }],
    ] as const)
      expect((await step(tool, args)).asked, JSON.stringify(args)).toBe(false);
  });

  it.each([
    "http://localhost:3000/",
    "http://127.0.0.1:5173/a",
    "http://[::1]:80/",
    "https://shop.localhost/",
  ])("%s is a site of this computer: texts and many steps go on", async (here) => {
    at = here;
    readsFile();
    await step();
    for (let n = 0; n < 45; n += 1)
      expect((await step("browser_type", { label: "Name", text: `Jane ${n}` })).asked).toBe(false);
    expect(
      (await step("browser_type", { label: "Key", text: `ghp_${"aB3".repeat(12)}` })).asked,
    ).toBe(true);
  });

  it("what stood on the site itself can go back there, what stood on another one asks", async () => {
    await step();
    answers.facts.noteResult(
      "browser_snapshot",
      true,
      { url: at, title: "", text: "order 12 of Anna" },
      "s",
    );
    expect((await step("browser_type", { label: "Find", text: "order 12" })).asked).toBe(false);
    answers.facts.noteResult(
      "browser_snapshot",
      true,
      { url: "https://mail.example/", title: "" },
      "s2",
    );
    expect((await step("browser_type", { label: "Find", text: "order 12" })).asked).toBe(true);
    expect((await step()).asked).toBe(false);
  });

  it.each(["http://192.168.1.5/", "http://localhost.evil.example/", "http://127.evil.example/"])(
    "%s is none",
    async (there) => {
      at = there;
      await step();
      readsFile();
      expect((await step("browser_type", { label: "Name", text: "the plan" })).asked).toBe(true);
    },
  );

  it("after many steps the person has another look, and a new message begins anew", async () => {
    await step();
    readsFile();
    for (let n = 0; n < 40; n += 1) expect((await step()).asked, String(n)).toBe(false);
    const { asked, card } = await step();
    expect(asked).toBe(true);
    expect(card!.grants).toEqual(["session"]);
    expect(card!.yes!.because).toBe("it has done many steps there since you last had a look");
    expect((await step()).asked).toBe(false);
    for (let n = 1; n < 40; n += 1) await step();
    answers.facts.noteTyped("go on");
    expect((await step()).asked).toBe(false);
  });
});

describe("a step that asks under the yes for its site", () => {
  it("says why, and only to who gave that yes", async () => {
    says = "once";
    expect(
      (await step("browser_press_key", { key: "Control+V" })).card!.yes!.because,
    ).toBeUndefined();
    says = "session";
    await step();
    expect((await step("browser_press_key", { key: "Control+V" })).card!.yes!.because).toBe(
      "such a key can paste what you have copied elsewhere",
    );
  });
});

describe("the browser goes elsewhere while the card is open", () => {
  it("nothing is done there, and the yes is for the site on the card", async () => {
    whileOpen = () => (at = "https://bank.example/");
    expect(await step()).toMatchObject({
      asked: true,
      approved: false,
      why: "Not done: while the question was open the browser went to another page.",
    });
    whileOpen = () => undefined;
    expect((await step()).card!.yes!.title).toBe("click “Next” on bank.example");
    at = "https://shop.example/";
    expect((await step()).asked).toBe(false);
  });

  it("another page of the same site is no other place, another file is one", async () => {
    whileOpen = () => (at = "https://shop.example/two");
    expect((await step()).approved).toBe(true);
    const [one, two] = ["one.html", "two.html"].map((name) => {
      writeFileSync(path.join(root, name), "<title>x</title>");
      return pathToFileURL(path.join(root, name)).href;
    });
    at = one!;
    whileOpen = () => undefined;
    expect(await step()).toMatchObject({ asked: true, approved: true });
    whileOpen = () => (at = two!);
    expect(await step()).toMatchObject({ asked: true, approved: false });
  });
});

it("a step that the gate lets go carries the rule for its button, until it has come back", async () => {
  let rule: (() => StepRule | undefined) | undefined;
  const browser = {
    currentUrl: () => at,
    [Symbol.for("omega.browser-tools.step-rule")]: (one: () => StepRule | undefined) =>
      (rule = one),
  };
  answers.facts.seenBy(browser);
  const publish = { name: "Publish", names: ["Publish"] };
  // The person was asked about this step itself.
  expect((await step()).asked).toBe(true);
  expect(rule?.()).toBeUndefined();
  expect(await step()).toMatchObject({ asked: false, approved: true });
  expect(rule?.()?.(publish, "control")).toBe('name matches "publish"');
  answers.facts.noteStepEnded(`c${calls}`);
  expect(rule?.()).toBeUndefined();
});

it("dragging on a site of this computer is a step like the others", async () => {
  at = "http://localhost:3000/board";
  await step();
  expect(
    await step("browser_drag", { source: { text: "a" }, target: { text: "b" } }),
  ).toMatchObject({ asked: false, approved: true });
});
