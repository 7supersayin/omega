import { useState } from "react";
import type { Rule } from "../../rules.js";
import type { WithTheme } from "../types.js";
import { asksBeforeChanges } from "../../rule-places.js";
import { type ChoiceLine, ChoiceScreen } from "./ChoiceScreen.js";

/** A file with instructions, such as AGENTS.md. */
export interface InstructionFile {
  readonly path: string;
  /** Read with every message; else it waits until the folder is trusted, or is too long. */
  readonly isRead: boolean;
}

/** What can be done with a fact. */
type FactAnswer = "keep" | "every-chat" | "this-project" | "forget";

/**
 * `/memory`: what Omega remembers. First the rules, which go along with every message, then the facts, which go along when a message has to do with
 * them. Enter on a rule asks once and takes it away; Enter on a fact offers to follow it as a rule, or to forget it, where `/forget` shows first what goes.
 */
export interface MemoryScreenProps extends WithTheme {
  readonly rules: readonly Rule[];
  readonly facts: readonly string[];
  readonly files?: readonly InstructionFile[];
  /** Those among them that no chat uses, each with why. */
  readonly unused?: ReadonlyMap<string, string>;
  readonly columns: number;
  readonly rows: number;
  readonly onTakeAway: (rule: Rule) => void;
  readonly onForget: (fact: string) => void;
  /** Follow this fact as a rule from now on. */
  readonly onFollow: (fact: string, everyChat: boolean) => void;
  /** All about the files with instructions, as text in the chat. */
  readonly onFile?: () => void;
  /** Everything as text in the chat, with what Omega learned and noted by itself. */
  readonly onAll: () => void;
  readonly onClose: () => void;
  /** Text is the begin of a message and goes there; the caller closes the list. */
  readonly onText: (text: string, isPaste: boolean) => void;
}

type Line =
  | { readonly kind: "rule"; readonly rule: Rule }
  | { readonly kind: "fact"; readonly fact: string }
  | { readonly kind: "file" }
  | { readonly kind: "all" };

const holds = (rule: Rule): string =>
  rule.project === undefined ? "rule for every chat" : "rule for this project";

export function MemoryScreen({
  theme,
  rules,
  facts,
  files = [],
  unused,
  columns,
  rows,
  onTakeAway,
  onForget,
  onFollow,
  onFile,
  onAll,
  onClose,
  onText,
}: MemoryScreenProps) {
  const [open, setOpen] = useState<Extract<Line, { kind: "rule" | "fact" }> | undefined>(undefined);
  const [last, setLast] = useState<Line | undefined>(undefined);
  if (open?.kind === "fact") {
    const { fact } = open;
    const lines: ChoiceLine<FactAnswer>[] = [
      {
        value: "keep",
        words: "Leave it as it is",
        more: unused?.get(fact) ?? "the chats of this project use it",
      },
      {
        value: "every-chat",
        words: "Follow it in every chat",
        more: "goes along with every message",
      },
      {
        value: "this-project",
        words: "Follow it in this project",
        more: "goes along with every message here",
      },
      { value: "forget", words: "Forget it" },
    ];
    return (
      <ChoiceScreen
        key={fact}
        theme={theme}
        columns={columns}
        title={`“${fact}”`}
        lines={lines}
        onChoose={(answer) => {
          if (answer === "keep") setOpen(undefined);
          else if (answer === "forget") onForget(fact);
          else onFollow(fact, answer === "every-chat");
        }}
        onBack={() => setOpen(undefined)}
        onText={onText}
      />
    );
  }
  if (open !== undefined) {
    const { rule } = open;
    return (
      <ChoiceScreen
        key={rule.id}
        theme={theme}
        columns={columns}
        title="Take this rule away?"
        notes={[
          `“${rule.words}”`,
          `It is a ${holds(rule)}.${rule.places === undefined ? "" : ` ${asksBeforeChanges(rule.places)}`} Taken away, Omega forgets it.`,
        ]}
        digits={false}
        lines={[
          { value: "keep", words: "No, keep it" },
          { value: "gone", words: "Yes, take it away" },
        ]}
        onChoose={(answer) => {
          if (answer === "gone") onTakeAway(rule);
          else setOpen(undefined);
        }}
        onBack={() => setOpen(undefined)}
        onText={onText}
      />
    );
  }
  const lines: ChoiceLine<Line>[] = [
    ...rules.map((rule) => ({
      value: { kind: "rule", rule } as const,
      words: rule.words,
      more: holds(rule),
    })),
    ...files.map(({ path, isRead }) => ({
      value: { kind: "file" } as const,
      words: path,
      more: isRead ? "file with rules, read with every message" : "file with rules, not read now",
      warns: !isRead,
    })),
    ...facts.map((fact) => ({
      value: { kind: "fact", fact } as const,
      words: fact,
      more: unused?.get(fact) ?? "used when it fits",
    })),
    { value: { kind: "all" }, words: "Show everything as text" },
  ];
  return (
    <ChoiceScreen
      theme={theme}
      columns={columns}
      room={Math.max(3, rows - 12)}
      title="What Omega remembers"
      notes={
        rules.length + facts.length + files.length === 0
          ? ["Nothing yet. Write “remember that …”, or “from now on always …”, and it stands here."]
          : []
      }
      lines={lines}
      marked={lines.find(({ value }) => sameLine(value, last))?.value}
      onChoose={(line) => {
        setLast(line);
        if (line.kind === "all" || line.kind === "file") {
          if (line.kind === "all") onAll();
          else onFile?.();
          return undefined;
        }
        setOpen(line);
        return "stays";
      }}
      onBack={onClose}
      onText={onText}
    />
  );
}

const sameLine = (one: Line, other: Line | undefined): boolean =>
  other !== undefined &&
  one.kind === other.kind &&
  (one.kind !== "rule" || (other.kind === "rule" && one.rule.id === other.rule.id)) &&
  (one.kind !== "fact" || (other.kind === "fact" && one.fact === other.fact));
