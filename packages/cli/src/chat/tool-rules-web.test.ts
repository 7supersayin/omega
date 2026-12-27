/** A rule that asks before a page, beside the questions that the chat has about an address by itself: the yes for a site speaks for none of those. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createWebFetchTool,
  InMemoryMemoryStore,
  InMemoryTraceSink,
  type JsonObject,
  LocalSandbox,
  type ModelProvider,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHAT_AGENT_ID } from "./agent-runtime.js";
import { chatApprovalRequirement, makeChatApproveTool } from "./approval-gate.js";
import { createChatOmegaRuntime } from "./omega-runtime.js";
import { omegaWrote } from "./request-lines.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-rule-web-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The chat's own runtime with a model that opens one page for each message, and a person who gives one answer to each card. */
function chat(ask: readonly string[] | undefined) {
  const answers = new SessionToolApprovals();
  const cards: ChatConfirmRequest[] = [];
  const opened: string[] = [];
  let urls: string[] = [];
  let answer: "kept" | "no" = "no";
  let count = 0;
  const profile = () =>
    ask === undefined ? undefined : { name: "careful", source: "managed", tools: { ask } };
  const provider: ModelProvider = {
    id: "stand-in",
    supports: ["text"],
    generate: async () => {
      const next = urls.shift();
      count += 1;
      return next === undefined
        ? { content: "done" }
        : {
            content: "",
            toolCalls: [
              { id: `c${count}`, name: "web_fetch", arguments: { url: next } as JsonObject },
            ],
          };
    },
  };
  const tool = createWebFetchTool({
    id: "none",
    fetchPage: async (page: string) => {
      opened.push(page);
      return { url: page, title: "A page", text: "words" };
    },
  } as never);
  const io = {
    stdout: { write: () => true },
    env: {},
    sessionToolApprovals: answers,
    getPermissionProfile: profile,
    confirm: async (card: ChatConfirmRequest) => {
      cards.push(card);
      if (answer === "kept") void card.onApprovalScope?.("session");
      else card.reportDecline?.("denied");
      return answer === "kept";
    },
  } as never;
  const sandbox = new LocalSandbox(chatSandboxPolicy(root, { confineShell: "off" }));
  const runtime = createChatOmegaRuntime({
    args: ["--lean"],
    cfgArgs: [],
    provider,
    model: "stand-in",
    tools: [tool],
    memory: new InMemoryMemoryStore(),
    cardFacts: () => answers.facts,
    approveTool: makeChatApproveTool(
      io,
      true,
      sandbox,
      false,
      () => [],
      undefined,
      true,
      () => "default",
      () => [],
      () => true,
    ),
    approvalRequired: chatApprovalRequirement(
      () => "default",
      () => true,
      { env: {}, profile, root: () => root } as never,
    ),
    trustAllowsAutoApprovals: () => true,
    sandboxFactory: () => sandbox,
    trace: new InMemoryTraceSink(),
    isTty: true,
    json: false,
    io,
  } as never);
  runtime.app.registerAgent({
    spec: {
      id: CHAT_AGENT_ID,
      name: "Omega",
      model: "stand-in",
      instructions: omegaWrote("Help the person."),
      tools: [tool.name],
    },
    tools: [tool],
  } as never);
  return {
    answers,
    /** The cards of this message, and whether the page was opened. */
    say: async (message: string, pages: string | string[], given: typeof answer) => {
      answers.nextMessage(message);
      urls = [pages].flat();
      answer = given;
      cards.length = 0;
      opened.length = 0;
      await runtime.app.run(CHAT_AGENT_ID, { input: message });
      return {
        cards: cards.length,
        offers: cards[0]?.grants,
        because: cards[0]?.yes?.because,
        opened: opened.length,
      };
    },
  };
}

const RULES: readonly { readonly rule: readonly string[] }[] = [
  { rule: ["web_fetch"] },
  { rule: ["web_*"] },
  { rule: ["WebFetch(domain:shop.example)", "WebFetch(domain:192.168.1.1)"] },
];
describe.each(RULES)("with the rule $rule", ({ rule }) => {
  it("the yes for the site covers its other pages, and none that the chat asks about without a rule", async () => {
    const one = chat(rule);
    const kept = await one.say(
      "my order is 48213377, see https://shop.example/help",
      "https://shop.example/help",
      "kept",
    );
    expect(kept).toMatchObject({ cards: 1, offers: ["session"], opened: 1 });
    expect(await one.say("go on", "https://shop.example/terms", "no")).toMatchObject({
      cards: 0,
      opened: 1,
    });
    for (const typed of [
      "https://shop.example/track?o=48213377",
      "https://shop.example/a/48213377/b",
      "https://shop.example:8080/",
      "https://me@shop.example/",
    ]) {
      expect([typed, await one.say("where is it", typed, "no")]).toEqual([
        typed,
        { cards: 1, offers: [], because: expect.stringMatching(/ so \(.+\), and .+/u), opened: 0 },
      ]);
    }
    one.answers.facts.noteRead(
      "the loss in the third quarter was 918273645 euros at Kestrel Harbour",
    );
    expect(await one.say("go on", "https://shop.example/?loss=918273645", "no")).toMatchObject({
      cards: 1,
      offers: [],
      opened: 0,
    });
  });

  it("a yes for an address in the own network is for that one time", async () => {
    const one = chat(rule);
    expect(await one.say("what does my router say", "http://192.168.1.1/", "kept")).toMatchObject({
      cards: 1,
      offers: [],
      opened: 1,
    });
    expect(await one.say("and now", "http://192.168.1.1/reboot?now=1", "no")).toMatchObject({
      cards: 1,
      offers: [],
      opened: 0,
    });
  });
});

it("the yes of a rule for a part of a site leaves the question about its other pages as it is without the rule", async () => {
  const [ruled, plain] = [chat(["web_fetch:*shop.example/help*"]), chat(undefined)];
  expect(
    await ruled.say("see https://shop.example/help", "https://shop.example/help", "kept"),
  ).toMatchObject({ cards: 1, opened: 1 });
  const other = "https://shop.example/other";
  const { cards, offers, opened } = await plain.say("go on", other, "no");
  expect([cards, opened]).toEqual([1, 0]);
  expect(await ruled.say("go on", other, "no")).toMatchObject({ cards, offers, opened });
});

it("a no to a page under a rule is a no for this message: nobody is asked about the next one, and nothing is opened", async () => {
  const one = chat(["web_fetch"]);
  expect(
    await one.say(
      "which laptop is quiet",
      ["https://made-up-1.example/a", "https://made-up-2.example/a"],
      "no",
    ),
  ).toMatchObject({ cards: 1, opened: 0 });
  expect(await one.say("and which phone", "https://made-up-3.example/a", "kept")).toMatchObject({
    cards: 1,
    opened: 1,
  });
});
