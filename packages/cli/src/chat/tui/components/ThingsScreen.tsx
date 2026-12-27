import { useState } from "react";
import type { Thing, ThingAct, Things } from "../things.js";
import type { WithTheme } from "../types.js";
import { type ChoiceLine, ChoiceScreen } from "./ChoiceScreen.js";
import { PickList } from "./PickList.js";

/** From this many on, typing searches the list; in a short one it is the begin of a message. */
const SEARCHED_FROM = 10;
/** The rows of a window that a list leaves to the rest of it. */
const OTHER_ROWS = 12;

export interface ThingsScreenProps extends WithTheme {
  readonly things: Things;
  readonly columns: number;
  readonly rows: number;
  readonly onClose: () => void;
  readonly onText: (text: string, isPaste: boolean) => void;
}

/**
 * A list of things that Omega has: connected tools, skills, hooks, plugins. Enter on one says what it is and what can be done with it, Esc
 * goes one step back. What a line does closes the screen, unless it says that it stays.
 */
export function ThingsScreen({ theme, things, columns, rows, onClose, onText }: ThingsScreenProps) {
  const [open, setOpen] = useState<Thing | undefined>(undefined);
  const [last, setLast] = useState<string | undefined>(undefined);
  const frame = { theme, columns, room: Math.max(3, rows - OTHER_ROWS) };
  const run = (act: ThingAct): void => {
    onClose();
    act.run();
  };
  const goBack = (): void => {
    onClose();
    things.onBack?.();
  };
  if (open !== undefined) {
    const acts = open.acts ?? [];
    return (
      <ChoiceScreen<ThingAct | "back">
        key={open.id}
        {...frame}
        title={open.words}
        notes={open.notes ?? []}
        digits={false}
        lines={[
          ...acts.map((act) => ({ value: act, words: act.words, more: act.more })),
          { value: "back", words: "Back to the list" },
        ]}
        onChoose={(act) => (act === "back" ? setOpen(undefined) : run(act))}
        onBack={() => setOpen(undefined)}
        onText={onText}
      />
    );
  }
  const below = things.below ?? [];
  if (things.all.length >= SEARCHED_FROM) {
    return (
      <PickList
        theme={theme}
        columns={columns}
        terminalRows={rows}
        title={things.title}
        note={things.notes?.[0]}
        rows={things.all.map(({ id, words, more, isWarning }) => ({
          id,
          words,
          ...(more === undefined ? {} : { more }),
          ...(isWarning === true ? { warns: true } : {}),
        }))}
        lastRows={below.map(({ words, more }, at) => ({
          id: `below-${at}`,
          words,
          ...(more === undefined ? {} : { more }),
        }))}
        startAt={last}
        onPick={(id) => {
          const act = /^below-(\d+)$/u.exec(id);
          if (act !== null) {
            run(below[Number(act[1])]!);
            return "closed";
          }
          setLast(id);
          setOpen(things.all.find((thing) => thing.id === id));
          return undefined;
        }}
        onBack={goBack}
      />
    );
  }
  const lines: ChoiceLine<Thing | ThingAct>[] = [
    ...things.all.map((thing) => ({
      value: thing,
      words: thing.words,
      more: thing.more,
      warns: thing.isWarning === true,
    })),
    ...below.map((act) => ({ value: act, words: act.words, more: act.more })),
  ];
  return (
    <ChoiceScreen
      {...frame}
      title={things.title}
      notes={things.notes ?? []}
      digits={things.isQuestion !== true}
      lines={lines}
      marked={things.all.find(({ id }) => id === last)}
      onChoose={(chosen) => {
        if ("run" in chosen) {
          run(chosen);
          return undefined;
        }
        setLast(chosen.id);
        setOpen(chosen);
        return "stays";
      }}
      onBack={goBack}
      onText={onText}
    />
  );
}
