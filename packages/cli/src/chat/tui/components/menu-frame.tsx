import { useStdout } from "ink";
import type { ReactNode } from "react";
import type { WithTheme } from "../types.js";
import { ChoiceHint } from "./choice-hint.js";
import { ListCard } from "./surface/ListCard.js";
import type { Tab } from "./surface/TabRow.js";

export type MenuTab = Tab;

export interface MenuFrameProps extends WithTheme {
  /** Of the window. */
  readonly columns?: number | undefined;
  readonly rows?: number | undefined;
  readonly title: string;
  /** The groups that share the list, in place of its name. */
  readonly tabs?: readonly MenuTab[] | undefined;
  /** What is typed to search a list that has the keys to itself. */
  readonly typed?: string | undefined;
  /** At the right of the title, as in `1 to 10 of 62`. */
  readonly count?: string | undefined;
  /** The keys, in the last row. */
  readonly hint?: string | undefined;
  readonly isSearched?: boolean;
  readonly children: ReactNode;
}

/** What the lists above the message box stand on: the same head, surface and row of keys as every other list. */
export function MenuFrame({
  theme,
  columns,
  rows,
  title,
  tabs,
  typed,
  count,
  hint,
  isSearched = false,
  children,
}: MenuFrameProps) {
  const { stdout } = useStdout();
  return (
    <ListCard
      theme={theme}
      columns={columns ?? stdout?.columns ?? 80}
      rows={rows ?? stdout?.rows}
      title={title}
      tabs={tabs}
      typed={typed}
      note={count}
      {...(hint === undefined
        ? {}
        : { foot: <ChoiceHint theme={theme} text={hint} isSearched={isSearched} /> })}
    >
      {children}
    </ListCard>
  );
}
