/** The list "Accounts" (`/login` with something connected, and `/auth`), and what can be done with the one that was chosen. */
import { useState } from "react";
import {
  ACCOUNTS_TITLE,
  type AccountStep,
  type AccountsHost,
  accountRows,
  accountSteps,
  accountTitle,
  connectedAccounts,
  firstAccountMarked,
} from "../account-rows.js";
import type { WithTheme } from "../types.js";
import { PickList } from "./PickList.js";

export interface AccountsScreenProps extends WithTheme, AccountsHost {
  readonly columns: number;
  readonly rows: number;
  /** It opened because a message has no model: the mark is on an account, and an Enter that was meant for the message takes nothing. */
  readonly openedItself?: boolean;
  readonly onAdd: () => void;
  readonly onStep: (vendor: string, step: AccountStep) => void;
  /** A key that was pasted here is a new account. */
  readonly onKey: (text: string) => void;
  readonly onBack: () => void;
}

export function AccountsScreen({
  theme,
  options,
  isInUse,
  env,
  named,
  address,
  columns,
  rows,
  openedItself = false,
  onAdd,
  onStep,
  onKey,
  onBack,
}: AccountsScreenProps) {
  const [startAt, setStartAt] = useState(() => firstAccountMarked(options, openedItself));
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const account = connectedAccounts(options).find(({ vendor }) => vendor === chosen);
  if (account !== undefined)
    return (
      <PickList
        key={account.vendor}
        theme={theme}
        columns={columns}
        terminalRows={rows}
        title={accountTitle(account, address?.(account.vendor))}
        afterEnter
        rows={accountSteps(account, isInUse(account.vendor), address?.(account.vendor))}
        onPick={(step) => {
          onStep(account.vendor, step as AccountStep);
          return "closed";
        }}
        onBack={() => setChosen(undefined)}
      />
    );
  return (
    <PickList
      key="accounts"
      theme={theme}
      columns={columns}
      terminalRows={rows}
      title={ACCOUNTS_TITLE}
      rows={accountRows({ options, isInUse, env, ...(named !== undefined ? { named } : {}), ...(address !== undefined ? { address } : {}) })}
      startAt={startAt}
      openedItself={openedItself}
      afterEnter
      onKey={onKey}
      onPick={(id) => {
        if (id === "add") {
          onAdd();
          return "closed";
        }
        setStartAt(id);
        setChosen(id);
        return "drop"; // an Enter in the same read came before its steps were on the screen
      }}
      onBack={onBack}
    />
  );
}
