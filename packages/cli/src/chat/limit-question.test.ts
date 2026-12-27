/** The full screen asks at a used-up cost limit, and none of its sentences names a command to type. */
import { describe, expect, it } from "vitest";
import { createChatHardBudgetController, raiseWithBudget } from "./hard-budget.js";
import { limitQuestion, moneyLine, moneyQuestion, raisedLine } from "./limit-question.js";
import type { ModelCallPricing } from "./model-call-meter.js";

const PRICED = { providerId: "openai", model: "gpt-4.1" }; // $2 and $8 for a million tokens
const UNPRICED = { providerId: "ollama-of-mine", model: "nobody-knows" };
const PLAN = {
  providerId: "openai",
  model: "gpt-6.2-sol",
  route: { providerId: "openai", endpointId: "codex", modelId: "gpt-6.2-sol" },
};

function chat(budgetUsd: number, asks = true) {
  let route: ModelCallPricing = PRICED;
  const budget = createChatHardBudgetController({
    budgetUsd,
    getContext: () => route,
    goOn: raiseWithBudget,
    person: true,
    asks,
  });
  return {
    budget,
    spend: (usd: number) => {
      budget.beforeCall(route);
      const usage = { inputTokens: (usd / 2) * 1_000_000, outputTokens: 0 };
      budget.recordCall({ usage } as never, route);
    },
    use: (next: ModelCallPricing) => {
      route = next;
    },
  };
}
const labels = (choices: readonly { readonly label: string }[]) =>
  choices.map(({ label }) => label);

describe("a chat that asks at its cost limit", () => {
  it("asks once the limit is used up: twice as much, another amount, or stop", () => {
    const { budget, spend } = chat(5);
    spend(4.1);
    expect(budget.nearLimit()).toBe("82% of this chat's limit is used: $4.10 of $5.00.");
    expect(budget.usedUp()).toBeUndefined();
    spend(1);
    expect(budget.nearLimit({ voiceNotCounted: true })).toBe(
      "The limit of $5.00 for this chat is used up.",
    ); // no sum stands in it
    const question = limitQuestion(budget.usedUp()!);
    expect(question.title).toBe("The limit of $5.00 for this chat is used up.");
    expect(labels(question.choices)).toEqual([
      "Go on, up to $10.00",
      "Set another limit",
      "Stop here",
    ]);
    expect(labels(question.other.choices)).toEqual([
      "Up to $20.00",
      "Up to $50.00",
      "Up to $100.00",
      "Back",
    ]);
    expect(budget.setBudget(10)).toBeUndefined();
    expect(budget.usedUp()).toBeUndefined();
    expect(raisedLine(10)).toBe("This chat may cost up to $10.00 now.");
  });

  it.each([
    [0.004, 0.0085, ["Up to $0.01", "Up to $0.02", "Up to $0.05", "Back"]],
    [1.2, 2.4, ["Up to $5.00", "Up to $10.00", "Up to $20.00", "Back"]],
    [300, 700, ["Up to $1000.00", "Up to $2000.00", "Up to $5000.00", "Back"]],
  ])("offers round amounts above what a limit of %s goes to", (_limit, higherUsd, list) => {
    expect(labels(limitQuestion({ sentence: "", higherUsd }).other.choices)).toEqual(list);
  });

  it("shows the money under Down, and what opens there ends on leaving it", () => {
    const { budget, spend } = chat(5);
    spend(3.1);
    const money = budget.money()!;
    expect(moneyLine(money)).toBe("Money: $3.10 of $5.00");
    const question = moneyQuestion(money);
    expect(question.title).toBe("This chat may cost up to $5.00. $3.10 is used.");
    expect(labels(question.choices)).toEqual([
      "Raise it to $10.00",
      "Set another limit",
      "Leave it",
    ]);
    // The voice has its line only while it is silent for its price, and never the last place, on which the list opens.
    const silent = moneyQuestion(money, { silent: true, uncounted: false });
    expect(labels(silent.choices)).toEqual([
      "Raise it to $10.00",
      "Set another limit",
      "Read replies aloud. The voice costs extra and is not counted in the limit",
      "Leave it",
    ]);
    const speaks = { silent: false, uncounted: true };
    expect(moneyLine(money, speaks)).toBe("Money: $3.10 of $5.00, voice not counted");
    expect(labels(moneyQuestion(money, speaks).choices)).toHaveLength(3);
  });

  it("does not ask when a higher limit would not help, and says why in one sentence", () => {
    const { budget, spend, use } = chat(1);
    spend(1);
    use(UNPRICED);
    expect(budget.usedUp()).toBeUndefined();
    expect(budget.setBudget(5)).toBe(
      "Omega does not know what nobody-knows costs, so it cannot keep a limit.",
    );
    expect(budget.modelNote()).toBe(
      "Omega does not know what nobody-knows costs, so it cannot keep the limit of this chat. Nothing is sent on it. Choose another model to go on.",
    );
    const other = chat(5);
    other.use(UNPRICED);
    expect(() => other.spend(1)).toThrow(
      /^Not sent\. Omega does not know what nobody-knows costs, so it cannot keep the limit of this chat\.$/u,
    );
  });

  it("does not say that the price is unknown where a plan pays", () => {
    const { budget, use } = chat(5);
    use(PLAN);
    expect(budget.setBudget(10)).toBe(
      "gpt-6.2-sol is paid by your plan, not in dollars, so Omega cannot keep a limit.",
    );
    expect(budget.modelNote()).toBe(
      "gpt-6.2-sol is paid by your plan, not in dollars, so Omega cannot keep the limit of this chat. Nothing is sent on it. Choose another model to go on.",
    );
  });

  it("leaves the sentences of a chat in lines as they are", () => {
    const { budget, spend } = chat(5, false);
    spend(5);
    expect(budget.nearLimit()).toBe(
      "The cost limit of this chat is used up: $5.00 of $5.00. Nothing more is sent until you raise it: /budget 10",
    );
    expect(() => spend(1)).toThrow(/To go on, raise the limit: \/budget 10$/u);
  });
});
