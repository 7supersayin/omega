import type { ChatCommandIo } from "./types.js";

/**
 * With `--output-schema`, the text a model streams waits here until the schema check has spoken, so stdout holds one
 * answer: the first one when it fits, the second one when only that fits, and the first one again when neither does.
 * Whatever ends the turn early (a stop, a failed second request, the process ending) prints the first answer.
 */
export interface HeldAnswer {
  /** The chat's io, with stdout writes kept back while an answer is held. */
  readonly io: ChatCommandIo;
  /** Where a line about the request goes, such as a retry: in front of what is held, never between two parts of an answer. */
  readonly notices: ChatCommandIo;
  /** The model writes text that may be the answer: keep it back from here. */
  hold(): void;
  /** What is held is not the answer (a tool call follows it). Does nothing while a second answer is asked for. */
  pass(): void;
  /** A model call begins. What is held is an earlier part of the answer (a reply cut at the output limit), which it goes on with. */
  asked(): void;
  /** The reply of the call came whole: it counts, and no longer part that broke off before it. */
  whole(): void;
  /** The reply of the call broke off and is asked for again. Returns true when none of it was printed. */
  withdraw(): boolean;
  /** The latest reply may not be used at all: it is not printed later either. Returns true when none of it was printed. */
  drop(): boolean;
  /** The reply of the call is the whole answer: the parts held from earlier calls do not count. Returns true when none of them was printed. */
  replace(): boolean;
  /** The held answer was rejected and a second one is asked for. */
  askAgain(): void;
  /** The last answer counts. */
  accept(): void;
  /** The first answer counts, whatever came after it. */
  settle(): void;
}

const longer = (held: string, broken: string): string => (broken.length > held.length ? broken : held);

export function holdAnswer(io: ChatCommandIo): HeldAnswer {
  const out = io.stdout ?? process.stdout;
  let holding = false;
  let held = "";
  /** Where in `held` the reply of the current call begins. */
  let from = 0;
  let broken = "";
  let first: string | undefined;
  const print = (text: string): void => {
    holding = false;
    held = "";
    from = 0;
    broken = "";
    first = undefined;
    if (text.length > 0) out.write(text);
  };
  const ioThatHolds = (keep: (text: string) => void): ChatCommandIo => ({
    ...io,
    stdout: {
      ...(out.isTTY !== undefined ? { isTTY: out.isTTY } : {}),
      ...(out.columns !== undefined ? { columns: out.columns } : {}),
      write(text: string) {
        if (!holding) return out.write(text);
        keep(text);
        return true;
      },
    },
  });
  return {
    io: ioThatHolds((text) => {
      held += text;
    }),
    notices: ioThatHolds((text) => {
      // Behind a part that broke off it goes with that part when the part is withdrawn.
      if (held.length > from) held += text;
      else {
        held = text + held;
        from += text.length;
      }
    }),
    hold() {
      holding = true;
    },
    pass() {
      if (first === undefined) print(held);
    },
    asked() {
      from = held.length;
    },
    whole() {
      broken = "";
    },
    withdraw() {
      if (!holding) return false;
      broken = longer(broken, held);
      held = held.slice(0, from);
      return true;
    },
    drop() {
      if (!holding) return false;
      held = held.slice(0, from);
      return true;
    },
    replace() {
      if (!holding) return false;
      held = held.slice(from);
      from = 0;
      return true;
    },
    askAgain() {
      first = longer(held, broken);
      held = "";
      from = 0;
      broken = "";
      holding = true;
    },
    accept() {
      print(held);
    },
    settle() {
      print(first ?? longer(held, broken));
    },
  };
}
