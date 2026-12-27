import type { ModelProvider } from "@omega/core";
import { describe, expect, it } from "vitest";
import { costFactsForQuestion, type ChatCostFacts } from "./cost-question.js";
import { ChatLines } from "./request-lines.js";
import {
  CHAT_GATEWAY_NO_COST_REASON,
  CHAT_NO_LIST_PRICE_REASON,
  CHAT_PLAN_BILLED_REASON,
  priceChatTurn,
} from "./turn-cost.js";

const MESSAGE = "how much does this cost me";
const used: ChatCostFacts["cost"] = {
  inputTokens: 150_656,
  outputTokens: 2_561,
  usd: 0,
  priced: false,
  unpricedTurns: 0,
  unpricedReasons: [],
};
const facts = (cost: Partial<ChatCostFacts["cost"]>, route?: ModelProvider["route"]): string =>
  costFactsForQuestion(MESSAGE, {
    cost: { ...used, ...cost },
    model: "gpt-6.3-astra",
    ...(route !== undefined ? { route } : {}),
  }) ?? "";

const KEY = { providerId: "openai", endpointId: "api" } as unknown as ModelProvider["route"];
const PLAN = { providerId: "openai", endpointId: "codex" } as unknown as ModelProvider["route"];
const LOCAL = { providerId: "ollama", endpointId: "local" } as unknown as ModelProvider["route"];
const covered = "the person's subscription; nothing is billed per token.";

describe("a question about what the chat costs", () => {
  it("is answered from what Omega counted, with the command that shows it", () => {
    const note = facts({ usd: 0.1493, priced: true }, KEY);
    expect(note).toContain("150,656 tokens in and 2,561 tokens out so far");
    expect(note).toContain("Model now: gpt-6.3-astra.");
    expect(note).toContain("- Cost so far: about $0.15, by the price of each model.");
    expect(note).toContain("- Who pays from here on: the API key in use");
    expect(note).toContain("`/cost`");
    expect(facts({ usd: 0.004, priced: true }, KEY)).toContain("less than one cent");
  });

  it("names the subscription when that pays, before and after a first answer", () => {
    const before = facts({ inputTokens: 0, outputTokens: 0 }, PLAN);
    expect(before).toContain("Used: nothing counted yet.");
    expect(before).toContain("Cost so far: nothing.");
    expect(before).toContain(covered);
    const after = facts({ unpricedTurns: 3, unpricedReasons: [CHAT_PLAN_BILLED_REASON] }, PLAN);
    expect(after).toContain("Cost so far: no sum: the person's subscription covered it.");
    expect(after).toContain(covered);
  });

  it("says who pays now, also when somebody else paid before", () => {
    const planThenKey = facts(
      { unpricedTurns: 4, unpricedReasons: [CHAT_PLAN_BILLED_REASON] },
      KEY,
    );
    expect(planThenKey).toContain("the person's subscription covered it");
    expect(planThenKey).toContain("- Who pays from here on: the API key in use");
    const keyThenPlan = facts(
      { usd: 0.42, priced: true, unpricedTurns: 1, unpricedReasons: [CHAT_PLAN_BILLED_REASON] },
      PLAN,
    );
    expect(keyThenPlan).toContain(
      "about $0.42, by the price of each model. 1 more answer has no sum: the person's subscription covered it.",
    );
    expect(keyThenPlan).toContain(covered);
    // An own server behind `--backend gateway` or an endpoint of one's own: nothing is said about who runs it.
    expect(facts({}, undefined)).toContain("if the provider or server behind it bills at all");
  });

  it("says that the price is not known only where Omega does not know it", () => {
    expect(
      facts({ unpricedTurns: 1, unpricedReasons: [CHAT_NO_LIST_PRICE_REASON] }, KEY),
    ).toContain("Omega does not know the price of that model");
    expect(facts({ unpricedTurns: 1, unpricedReasons: [CHAT_GATEWAY_NO_COST_REASON] })).toContain(
      "the server named no price",
    );
    for (const known of [
      facts({ usd: 0.004, priced: true }, KEY),
      facts({ unpricedTurns: 1, unpricedReasons: [CHAT_PLAN_BILLED_REASON] }, PLAN),
    ]) {
      expect(known).not.toContain("does not know");
    }
  });

  it("reads the reason of a local model as the chat records it", () => {
    const turn = priceChatTurn({
      providerId: "ollama",
      usage: { inputTokens: 10, outputTokens: 2 },
      ...(LOCAL !== undefined ? { route: LOCAL } : {}),
    });
    const note = facts(
      { unpricedTurns: 1, unpricedReasons: [turn?.unpricedReason ?? "missing"] },
      LOCAL,
    );
    expect(note).toContain("a local model answered, which bills nothing");
    expect(note).toContain("- Who pays from here on: nobody; the model runs locally.");
  });

  it.each([
    "what did this chat cost so far?",
    "how much does this cost",
    "how many tokens have i used",
    "am i billed for this",
    "is this expensive",
    "who pays for this?",
    "is this free",
    "how much is this",
    "how much money did that take",
    "cost?",
    "cost so far",
    "token usage?",
    "tokens used so far",
    "how much $ so far",
    "what's my usage",
    "does this use my claude subscription",
    "is this on my plan",
    "was kostet mich das?",
    "combien ça coûte ?",
    "¿cuánto cuesta esto?",
    "iska kitna paisa lagega",
    "这个要多少钱",
  ])("knows the question %s", (message) => {
    expect(costFactsForQuestion(message, { cost: used, model: "m" })).toBeDefined();
  });

  it.each([
    "i do not want to spend more than 5 dollars here",
    "can you stop when we reach $5?",
    "set a limit of 5 dollars for this chat",
    "is there a way to cap the cost?",
    "what is my budget?",
    "stop at ten dollars please",
    "make sure this doesn't cost more than 2 euros",
  ])("hears a wish for a limit, and says who can set one: %s", (message) => {
    const facts = costFactsForQuestion(message, { cost: used, model: "m" });
    expect(facts).toContain("Do not promise to stop by yourself: only the limit stops the chat.");
  });

  it.each([
    "add a limit of 5 dollars to the checkout form",
    "implement a budget with a maximum per user in our app",
    "stop the server when the tests are through",
    "limit the list to 5 rows",
    "hello",
    "what does this project do",
    "fix the bug in add.js",
    "how much is 3 miles in km",
    "when is my birthday?",
    "fix the auth token bug in this file",
    "change the price in this file to 12",
    "write a test for the billing page",
    "fix the billing page",
    "rename cost to price",
    "is there a free port on 8080",
    "make a plan for adding a login page",
    `what is wrong with this? it should say what a plan costs. ${"The page shows nothing. ".repeat(8)}`,
  ])("sends nothing along with %s", (message) => {
    expect(costFactsForQuestion(message, { cost: used, model: "m" })).toBeUndefined();
  });
});

it.each(["how much does this chat cost?", "open a page for the budget of our customer"])(
  "every line of the facts for %s is known as Omega's own, so nothing counts as read",
  (message) => {
    const facts = costFactsForQuestion(message, {
      cost: { inputTokens: 1_200, outputTokens: 30, usd: 0.02, priced: true },
      model: "m",
      limitUsd: 5,
    });
    expect(facts).toBeDefined();
    expect(new ChatLines().foreignIn(facts!)).toEqual([]);
  },
);
