/** `/budget` shows, raises and lowers the cost limit of a chat that runs; it never raises it by itself, and a script cannot. */
import { afterEach, describe, expect, it } from "vitest";
import { createBudgetSlashCommand, standing } from "./budget-surface.js";
import { argsWithSettings } from "./cd-settings.js";
import { renderUnknownSlashCommand } from "./command-palette.js";
import { costFactsForQuestion } from "./cost-question.js";
import { createCostSlashCommand } from "./cost-surface.js";
import { goOnCommand, rememberLaunch } from "./go-on-command.js";
import {
  createChatHardBudgetController,
  hardBudgetSpentUsd,
  raiseWithBudget,
  spendStopReason,
} from "./hard-budget.js";

const PRICED = { providerId: "openai", model: "gpt-4.1" }; // $2 and $8 for a million tokens
const UNPRICED = { providerId: "ollama-of-mine", model: "nobody-knows" };

function chat(budgetUsd: number | undefined, more: { person?: boolean; json?: boolean } = {}) {
  let route = PRICED;
  const budget = createChatHardBudgetController({
    budgetUsd,
    getContext: () => route,
    goOn: raiseWithBudget,
    person: more.person !== false,
  });
  let out = "";
  const command = createBudgetSlashCommand<void>({
    io: { stdout: { write: (text: string) => ((out += text), true) } },
    json: more.json === true,
    person: () => more.person !== false,
    getBudget: () => budget,
  });
  return {
    budget,
    /** One answer of `usd` dollars. */
    spend: (usd: number) => {
      budget.beforeCall(route);
      budget.recordCall(
        { usage: { inputTokens: (usd / 2) * 1_000_000, outputTokens: 0 } } as never,
        route,
      );
    },
    use: (next: typeof PRICED) => {
      route = next;
    },
    type: async (line: string) => {
      out = "";
      await command.run(line);
      return out.trim();
    },
  };
}
afterEach(() => rememberLaunch([], {}));

describe("/budget", () => {
  it("shows the limit, what is used and what is left", async () => {
    const { spend, type } = chat(5);
    spend(1.2);
    expect(await type("/budget")).toBe(
      "Cost limit: $5.00. Used since you opened Omega: $1.20. Left: $3.80.",
    );
  });

  it("raises a limit that is reached, and the chat goes on with what it has used", async () => {
    const { budget, spend, type } = chat(1);
    spend(1.2);
    expect(() => spend(0.1)).toThrow(
      "Cost limit reached ($1.20 of $1.00 used), so no further call was sent. To go on, raise the limit: /budget 2.4",
    );
    expect(await type("/budget $3")).toBe(
      "Cost limit: $3.00. Used since you opened Omega: $1.20. Left: $1.80. It was $1.00.",
    );
    spend(1.7);
    expect(budget.isExceeded()).toBe(false);
    spend(0.2);
    expect(() => spend(0.1)).toThrow("Cost limit reached ($3.10 of $3.00 used)");
  });

  it("lowers it, also below what is used, and then nothing more is sent", async () => {
    const { spend, type } = chat(5);
    spend(2);
    expect(await type("/budget 1.5")).toBe(
      "Cost limit: $1.50. $2.00 was used since you opened Omega, so no further call is sent until the limit is higher. It was $5.00.",
    );
    expect(() => spend(0.1)).toThrow("Cost limit reached");
  });

  it("sets one in a chat without, which counted from its first call on", async () => {
    const { spend, type } = chat(undefined);
    spend(0.5);
    expect(await type("/budget")).toBe(
      "This chat has no cost limit. $0.50 was used since you opened Omega. /budget 10 sets one, with that in it.",
    );
    expect(await type("/budget 0.75")).toBe(
      "Cost limit: $0.75. Used since you opened Omega: $0.50. Left: $0.25.",
    );
    spend(0.3);
    expect(() => spend(0.1)).toThrow("Cost limit reached");
  });

  it("says how many calls had no known price, and sets no limit for such a model", async () => {
    const { budget, spend, use, type } = chat(undefined);
    use(UNPRICED);
    spend(1);
    budget.recordCall(undefined, UNPRICED);
    expect(await type("/budget 5")).toMatch(
      /^Not set: nobody-knows cannot be held to a cost limit \(.+\)\. \/model changes the model\.$/u,
    );
    expect(budget.budgetUsd).toBeUndefined();
    use(PRICED);
    expect(await type("/budget 5")).toBe(
      "Cost limit: $5.00. Used since you opened Omega: $0.00. Left: $5.00. 2 calls without a known price are not in it.",
    );
  });

  it("is lowered by the lines of a script, never raised or set", async () => {
    const script = chat(5, { person: false });
    expect(await script.type("/budget 50")).toBe(
      "Not raised: the cost limit of a script is set when it starts, with --max-budget-usd. It stays $5.00.",
    );
    expect(await script.type("/budget 4")).toContain("Cost limit: $4.00.");
    expect(script.budget.budgetUsd).toBe(4);
    expect(await chat(undefined, { person: false }).type("/budget 4")).toBe(
      "Not set: the cost limit of a script is set when it starts, with --max-budget-usd.",
    );
  });

  it.each(["7", "$7", "7$", "7 dollars", "7 USD", "$ 7", "7.00"])(
    "reads %s as an amount",
    async (amount) => {
      const { budget, type } = chat(5);
      expect(await type(`/budget ${amount}`)).toContain("Cost limit: $7.00.");
      expect(budget.budgetUsd).toBe(7);
    },
  );

  it.each(["off", "none", "0", "unlimited"])(
    "says that %s takes no limit away, and what does",
    async (word) => {
      const { budget, type } = chat(5);
      expect(await type(`/budget ${word}`)).toBe(
        "A cost limit cannot be taken away here. It is $5.00; a higher one does it, such as /budget 100.",
      );
      expect(budget.budgetUsd).toBe(5);
      expect(await chat(undefined).type(`/budget ${word}`)).toContain(
        "This chat has no cost limit.",
      );
    },
  );

  it("tells a script where its limit is set", async () => {
    expect(await chat(undefined, { person: false }).type("/budget")).toBe(
      "This chat has no cost limit. $0.00 was used since you opened Omega. The cost limit of a script is set when it starts, with --max-budget-usd.",
    );
  });

  it("says after a change of the model that nothing can be sent on it, and at the limit names /model first", () => {
    const { budget, spend, use } = chat(1);
    expect(budget.modelNote()).toBeUndefined();
    use(UNPRICED);
    expect(budget.modelNote()).toMatch(
      /^This chat has a cost limit, and nobody-knows cannot be held to it \(.+\)\. Until then nothing is sent on it\.$/u,
    );
    expect(() => budget.beforeCall(UNPRICED)).toThrow(
      /^Not sent: this chat has a cost limit, and nobody-knows cannot be held to it \(.+\)\. \/model changes the model\.$/u,
    );
    use(PRICED);
    spend(1.5);
    use(UNPRICED);
    expect(() => budget.beforeCall(UNPRICED)).toThrow(
      /^Cost limit reached \(\$1\.50 of \$1\.00 used\), so no further call was sent\. To go on, choose another model with \/model, then raise the limit: \/budget 3\. nobody-knows cannot be held to it \(.+\)\.$/u,
    );
    expect(spendStopReason(budget.exceededError())).toBe(
      "Cost limit reached ($1.50 of $1.00 used), so no further call was sent",
    );
    expect(chat(undefined).budget.modelNote()).toBeUndefined();
  });

  it.each(["-3", "ten", "1e9", "5 6", "NaN", "$"])("takes no %s", async (word) => {
    const { budget, type } = chat(5);
    expect(await type(`/budget ${word}`)).toBe(
      "usage: /budget | /budget <dollars>, such as /budget 10",
    );
    expect(budget.budgetUsd).toBe(5);
  });

  it("answers in JSON", async () => {
    const { spend, type } = chat(5, { json: true });
    spend(1);
    expect(JSON.parse(await type("/budget"))).toEqual({
      budget: {
        limitUsd: 5,
        leftUsd: 4,
        usedUsd: 1,
        uncountedCalls: 0,
        changed: false,
        text: "Cost limit: $5.00. Used since you opened Omega: $1.00. Left: $4.00.",
      },
    });
    expect(JSON.parse(await type("/budget x"))).toMatchObject({
      budget: { limitUsd: 5, changed: false, error: expect.stringContaining("usage") },
    });
  });
});

describe("on the way to the limit", () => {
  it("the chat says once that 80 percent are used, and once that all of it is", () => {
    const { budget, spend } = chat(5);
    const said = [2, 2.1, 0.2, 0.6, 0.2].map((usd) => {
      if (!budget.isExceeded()) spend(usd);
      return budget.nearLimit();
    });
    expect(said).toEqual([
      undefined,
      "82% of this chat's cost limit is used: $4.10 of $5.00. /budget 10 raises it.",
      undefined,
      undefined,
      "The cost limit of this chat is used up: $5.10 of $5.00. Nothing more is sent until you raise it: /budget 10",
    ]);
  });

  it("says beside the sum, and nowhere else, that a voice is not counted", () => {
    const sums = { voiceNotCounted: true };
    const { budget, spend } = chat(5);
    spend(4.5);
    expect(budget.nearLimit(sums)).toContain(" is used: $4.50 of $5.00, voice not counted. ");
    spend(1);
    expect(budget.nearLimit(sums)).toContain(" is used up: $5.50 of $5.00, voice not counted. ");
  });

  it("a new limit counts anew, and a chat without one says nothing", async () => {
    const { budget, spend, type } = chat(5);
    spend(4.5);
    expect(budget.nearLimit()).toContain("90%");
    await type("/budget 10");
    expect(budget.nearLimit()).toBeUndefined();
    spend(4);
    expect(budget.nearLimit()).toBe(
      "85% of this chat's cost limit is used: $8.50 of $10.00. /budget 20 raises it.",
    );
    const free = chat(undefined);
    free.spend(100);
    expect(free.budget.nearLimit()).toBeUndefined();
  });
});

describe("the way to /budget", () => {
  it.each(["/limit 5", "/spend", "/money"])(
    "is the first command that %s is answered with",
    (line) => {
      const { suggestions } = JSON.parse(
        renderUnknownSlashCommand(line, [], { json: true }),
      ).commandError;
      expect(suggestions[0].name).toBe("/budget");
    },
  );

  it("is in the answer to a question about a spending limit", () => {
    const cost = { inputTokens: 0, outputTokens: 0, usd: 0, priced: false };
    const facts = (limitUsd?: number) =>
      costFactsForQuestion("How can I set a spending limit for this chat?", {
        cost,
        model: "m",
        limitUsd,
      });
    expect(facts()).toContain(
      "- Cost limit: none. The person sets one for this chat by typing `/budget 10` for $10",
    );
    expect(facts(5)).toContain("- Cost limit: $5.");
  });

  it("is in /cost, for a person and not in a record", () => {
    let out = "";
    const command = (json: boolean) =>
      createCostSlashCommand<void>({
        io: { stdout: { write: (text: string) => ((out += text), true) } },
        json,
        getCost: () => ({ inputTokens: 900, outputTokens: 5, usd: 0.5, priced: true }),
        getLimit: () => standing(chat(5).budget),
      });
    command(false).run("/cost");
    expect(out).toMatch(
      /\n {2}Cost limit: \$5\.00\. Used since you opened Omega: \$0\.00\. Left: \$5\.00\.\n$/u,
    );
    out = "";
    command(true).run("/cost");
    expect(Object.keys(JSON.parse(out))).toEqual(["cost"]);
  });
});

describe("a limit that /budget set", () => {
  it("goes along with /cd and /restart, and into the command that goes on with the chat", async () => {
    rememberLaunch(["--backend", "openai", "--max-budget-usd", "5"], {});
    const { budget, spend, type } = chat(5);
    spend(1);
    await type("/budget 8");
    expect(goOnCommand().command).toBe("omega chat --continue --backend openai --max-budget-usd 8");
    const now = { browser: "auto", budgetUsd: budget.budgetUsd } as never;
    expect(
      argsWithSettings(["--max-budget-usd", "5", "--backend", "openai"], now, false, {}),
    ).toEqual(["--backend", "openai", "--max-budget-usd", "8"]);
    expect(hardBudgetSpentUsd(budget)).toBe(1);
  });

  it("goes into that command with the model it was set on, where the start named another", async () => {
    let route = { backend: "openai", model: "gpt-4.1" };
    const type = async (args: readonly string[]) => {
      rememberLaunch(args, {});
      const command = createBudgetSlashCommand<void>({
        io: { stdout: { write: () => true } },
        json: false,
        person: () => true,
        getBudget: () => chat(undefined).budget,
        getRoute: () => route,
      });
      await command.run("/budget 8");
      return goOnCommand().command;
    };
    const start = ["--backend", "mine", "--model", "nobody-knows"];
    const now = "omega chat --continue --backend openai --model gpt-4.1 --max-budget-usd 8";
    expect(await type(start)).toBe(now);
    route = { backend: "openai", model: "gpt-5.6" };
    expect(goOnCommand().command).toBe(now.replace("gpt-4.1", "gpt-5.6"));
    // Without a named model the next start chooses as this one did, and `auto` stays.
    expect(await type([])).toBe("omega chat --continue --max-budget-usd 8");
    expect(await type(["--model", "auto"])).toBe(
      "omega chat --continue --model auto --max-budget-usd 8",
    );
  });

  it("is not in the reason that a chat keeps of a stop", () => {
    const { budget, spend } = chat(1);
    spend(2);
    expect(spendStopReason(budget.exceededError())).toBe(
      "Cost limit reached ($2.00 of $1.00 used), so no further call was sent",
    );
  });
});
