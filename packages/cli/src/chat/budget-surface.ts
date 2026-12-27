/**
 * `/budget`: the cost limit of this chat, while it runs. Alone it shows the limit, what is used and what is left; with a
 * number it sets the limit, what was used since Omega was opened included, also before a /new. It never changes by itself, and only a person
 * at a terminal raises it: the lines of a script can hold what anybody wrote, so there it can only be lowered.
 */
import type { ChatSlashCommand } from "../chat-slash-registry.js";
import { regExpExec } from "../own-fields.js";
import { rememberLimit, type RouteInUse } from "./go-on-command.js";
import { type ChatHardBudgetController, formatBudgetUsd } from "./hard-budget.js";
import type { ChatCommandIo } from "./types.js";
import { writeOut } from "./utils.js";

export interface BudgetSlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  /** Whether a person types the lines of this chat. */
  readonly person: () => boolean;
  readonly getBudget: () => ChatHardBudgetController | undefined;
  /** What the chat runs on now. */
  readonly getRoute?: (() => RouteInUse | undefined) | undefined;
}

const USAGE = "usage: /budget | /budget <dollars>, such as /budget 10";
const NO_LIMIT = /^(?:0|clear|none|no|never|off|remove|reset|unlimited)$/iu;

/** Dollars as a person types them: `10`, `$10`, `2.50`, `5$`, `5 dollars`, `5 USD`. */
function dollars(word: string): number | undefined {
  const amount = Number(
    regExpExec(/^\$?\s?(\d{1,9}(?:\.\d{1,6})?)\s?(?:\$|usd|dollars?)?$/iu, word)?.[1] ?? Number.NaN,
  );
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

/** What stands in the chat: the limit, what is used and what is left, in one line. */
const SCRIPT_LIMIT = "The cost limit of a script is set when it starts, with --max-budget-usd.";

export function standing(budget: ChatHardBudgetController, person = true): string {
  const used = budget.spentUsd();
  const limit = budget.budgetUsd;
  if (limit === undefined)
    return `This chat has no cost limit. ${formatBudgetUsd(used)} was used since you opened Omega. ${person ? "/budget 10 sets one, with that in it." : SCRIPT_LIMIT}`;
  if (used >= limit)
    return `Cost limit: ${formatBudgetUsd(limit)}. ${formatBudgetUsd(used)} was used since you opened Omega, so no further call is sent until the limit is higher.`;
  return `Cost limit: ${formatBudgetUsd(limit)}. Used since you opened Omega: ${formatBudgetUsd(used)}. Left: ${formatBudgetUsd(limit - used)}.`;
}

export function createBudgetSlashCommand<Ctx>(
  input: BudgetSlashCommandInput,
): ChatSlashCommand<Ctx> {
  return {
    name: "/budget",
    summary: "the cost limit of this chat: /budget shows it, /budget 10 sets it to $10",
    acceptsArgs: true,
    source: "builtin",
    run: async (line) => {
      const words = line.trim().split(/\s+/u).slice(1);
      const json = input.json || words.includes("--json");
      const [word, ...rest] = words.filter((each) => each !== "--json");
      const budget = input.getBudget();
      const say = (text: string, changed: boolean, error?: string): void => {
        if (!json) {
          writeOut(input.io, `\n  ${text}\n`);
          return;
        }
        const used = budget?.spentUsd() ?? 0;
        const limit = budget?.budgetUsd;
        writeOut(
          input.io,
          `${JSON.stringify({
            budget: {
              ...(limit === undefined
                ? {}
                : { limitUsd: limit, leftUsd: Math.max(0, limit - used) }),
              usedUsd: used,
              uncountedCalls: budget?.uncountedCalls() ?? 0,
              changed,
              ...(error === undefined ? { text } : { error }),
            },
          })}\n`,
        );
      };
      const refuse = (text: string): void => say(text, false, text);
      if (budget === undefined) {
        refuse("This chat counts no cost.");
        return;
      }
      const left = budget.uncountedCalls();
      const missing =
        left === 0
          ? ""
          : ` ${left} ${left === 1 ? "call" : "calls"} without a known price ${left === 1 ? "is" : "are"} not in it.`;
      if (word === undefined) {
        say(`${standing(budget, input.person())}${missing}`, false);
        return;
      }
      const typed = [word, ...rest].join(" ");
      const limit = dollars(typed);
      if (limit === undefined) {
        const before = budget.budgetUsd;
        refuse(
          !NO_LIMIT.test(typed)
            ? USAGE
            : before === undefined
              ? standing(budget, input.person())
              : `A cost limit cannot be taken away here. It is ${formatBudgetUsd(before)}; a higher one does it, such as /budget ${10 * Math.max(10, Math.ceil(before))}.`,
        );
        return;
      }
      const before = budget.budgetUsd;
      if (!input.person() && (before === undefined || limit > before)) {
        refuse(
          before === undefined
            ? "Not set: the cost limit of a script is set when it starts, with --max-budget-usd."
            : `Not raised: the cost limit of a script is set when it starts, with --max-budget-usd. It stays ${formatBudgetUsd(before)}.`,
        );
        return;
      }
      await budget.askWhereItRuns();
      const reason = budget.setBudget(limit);
      if (reason !== undefined) {
        refuse(reason);
        return;
      }
      rememberLimit(limit, input.getRoute);
      say(
        `${standing(budget)}${before === undefined || before === limit ? "" : ` It was ${formatBudgetUsd(before)}.`}${missing}`,
        before !== limit,
      );
    },
  };
}
