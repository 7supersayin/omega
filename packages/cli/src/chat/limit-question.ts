/**
 * What the full screen asks once the cost limit of a chat is used up, and what it shows of the money before that, behind the
 * line under Down. Both open on the last choice, which spends nothing, because money that is spent does not come back. Only a
 * person at the screen is asked: a script stops, and says how it goes on (hard-budget.ts).
 */
import type { AccessChoice } from "./ended-access.js";
import { formatBudgetUsd, type LimitUsedUp, type MoneyNow } from "./hard-budget.js";
import { withVoiceNote } from "./voice-words.js";

/** A question and its choices, and the list that one of them opens in its place. */
interface Asked {
  readonly title: string;
  readonly choices: readonly AccessChoice[];
}
interface LimitQuestion extends Asked {
  readonly other: Asked;
}

const upTo = (limitUsd: number, label: string): AccessChoice => ({
  kind: "raise",
  label: `${label} ${formatBudgetUsd(limitUsd)}`,
  limitUsd,
});

/** More amounts, behind "Set another limit". */
const otherAmounts = (aboveUsd: number): Asked => ({
  title: "How much may this chat cost?",
  choices: [
    ...roundAmounts(aboveUsd).map((amount) => upTo(amount, "Up to")),
    { kind: "other", label: "Back" },
  ],
});

export const limitQuestion = ({ sentence, higherUsd }: LimitUsedUp): LimitQuestion => ({
  title: sentence,
  choices: [
    upTo(higherUsd, "Go on, up to"),
    { kind: "other", label: "Set another limit" },
    { kind: "not-now", label: "Stop here" },
  ],
  other: otherAmounts(higherUsd),
});

/** The voice of a chat with a cost limit. */
export interface VoiceUnderLimit {
  /** It is silent, and only because nobody knows what it costs. */
  readonly silent: boolean;
  /** It speaks because the person chose so, or it has spoken, and its cost is not in the sum. */
  readonly uncounted: boolean;
}

/** In place of the first reply that such a voice does not read. */
export const SILENT_UNDER_LIMIT =
  "Not read aloud: this chat has a cost limit, and the cost of the voice is not known. To hear replies all the same: Down, then Money.";

/** After the choice to hear them. */
export const SPOKEN_FROM_NOW_ON =
  "Replies are read aloud in this chat from now on. What the voice costs is not counted in the limit.";

/** The line under Down. */
export const moneyLine = ({ spentUsd, limitUsd }: MoneyNow, voice?: VoiceUnderLimit): string =>
  withVoiceNote(`Money: ${formatBudgetUsd(spentUsd)} of ${formatBudgetUsd(limitUsd)}`, {
    voiceNotCounted: voice?.uncounted,
  });

/** What Enter on {@link moneyLine} opens. */
export const moneyQuestion = (
  { spentUsd, limitUsd, higherUsd }: MoneyNow,
  voice?: VoiceUnderLimit,
): LimitQuestion => ({
  title: `This chat may cost up to ${formatBudgetUsd(limitUsd)}. ${withVoiceNote(`${formatBudgetUsd(spentUsd)} is used`, { voiceNotCounted: voice?.uncounted })}.`,
  choices: [
    upTo(higherUsd, "Raise it to"),
    { kind: "other", label: "Set another limit" },
    ...(voice?.silent === true
      ? [
          {
            kind: "speak",
            label: "Read replies aloud. The voice costs extra and is not counted in the limit",
          } as const,
        ]
      : []),
    { kind: "not-now", label: "Leave it" },
  ],
  other: otherAmounts(higherUsd),
});

/** Round amounts above `usd`, as a person names them: 20, 50, 100. */
function roundAmounts(usd: number, count = 3): readonly number[] {
  const amounts: number[] = [];
  for (let power = Math.floor(Math.log10(usd)); amounts.length < count; power += 1)
    for (const digit of [1, 2, 5]) {
      const amount = Number(`${digit}e${power}`);
      if (amount > usd && amounts.length < count) amounts.push(amount);
    }
  return amounts;
}

/** Said once the limit is higher. */
export const raisedLine = (limitUsd: number): string =>
  `This chat may cost up to ${formatBudgetUsd(limitUsd)} now.`;
