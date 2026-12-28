import { Box, Text } from "ink";
import { CANONICAL_COMPUTE_PRICING, formatUsdBalance, FUTURE_AGI_PLANS, normalizeFutureAgiPlanId, type SubscribeViewData } from "../../../auth/plans.js";
import { cellWidth, padToCells } from "../../cell-width.js";
import type { WithTheme } from "../types.js";
import { ChoiceScreen } from "./ChoiceScreen.js";
import { AddressRow } from "./InsufficientCreditsCard.js";
import { wrapWords } from "./approval-card-text.js";

export interface SubscribeCardOverlayProps extends WithTheme {
  readonly data: SubscribeViewData;
  readonly columns?: number;
  readonly onRefresh?: () => void;
  readonly onClose?: () => void;
  /** Text is the begin of a message and goes there; the caller closes the page. */
  readonly onText?: ((text: string, isPaste: boolean) => void) | undefined;
}

const widthOf = (texts: readonly string[]): number => Math.max(...texts.map((text) => cellWidth(text)));
const NAMES = widthOf(FUTURE_AGI_PLANS.map(({ name }) => name));
const PRICES = widthOf(FUTURE_AGI_PLANS.map(({ priceLabel }) => priceLabel));

/** `/subscribe`: the plans with their prices, the one in use, and where it is changed. */
export function SubscribeCardOverlay({ theme, data, columns, onRefresh, onClose, onText }: SubscribeCardOverlayProps) {
  const active = normalizeFutureAgiPlanId(data.activePlan);
  const { modelMarkupPct, vcpuPerHourUsd, pausedIdleUsd } = CANONICAL_COMPUTE_PRICING;
  return (
    <ChoiceScreen
      theme={theme}
      columns={columns}
      title="Future AGI plans"
      notes={[
        data.authenticated
          ? `${data.orgName ?? "Workspace"} (${data.accountLabel ?? "signed in"}) · ${formatUsdBalance(data.balanceUsd)} credit left`
          : "Not signed in. /login signs you in.",
      ]}
      lines={[
        { value: "close" as const, words: "Close" },
        ...(data.authenticated && onRefresh !== undefined ? [{ value: "again" as const, words: "Read the credit again" }] : []),
      ]}
      letters={{ r: "again" }}
      onChoose={(value) => {
        if (value === "close") return onClose?.();
        onRefresh?.();
        return "stays";
      }}
      onBack={() => onClose?.()}
      onText={onText}
    >
      <Box flexDirection="column" marginTop={1}>
        {FUTURE_AGI_PLANS.map((plan) => {
          const isYours = data.authenticated && plan.id === active;
          const width = Math.max(12, (columns ?? 80) - NAMES - PRICES - 6);
          const summary = `${isYours ? "your plan · " : ""}${plan.includedSummary}`;
          return (
            <Box key={plan.id} flexDirection="column">
              <Text color={theme.text} bold={isYours}>{`${padToCells(plan.name, NAMES)}  ${padToCells(plan.priceLabel, PRICES)}`}</Text>
              {wrapWords(summary, width).map((line, index) => <Text key={`${plan.id}-${index}`} color={theme.muted}>{`  ${line}`}</Text>)}
            </Box>
          );
        })}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text color={theme.muted}>
          {`${modelMarkupPct === 0 ? "Omega adds nothing to the price of a model." : `Omega adds ${modelMarkupPct}% to the price of a model.`} A cloud computer costs $${vcpuPerHourUsd} for each processor and hour while it works${pausedIdleUsd === 0 ? ", and nothing while it waits" : ""}.`}
        </Text>
        <AddressRow theme={theme} name="Change the plan  " address={data.subscribeUrl} />
        <AddressRow theme={theme} name="Add credit       " address={data.topUpUrl} />
      </Box>
    </ChoiceScreen>
  );
}
