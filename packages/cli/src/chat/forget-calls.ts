/**
 * A runtime remembers what its tools were called with, for later messages: the call that worked (core's runtime-tool-skill.ts)
 * and the ones that were tried (runtime-curiosity.ts). It lives as long as the program, so a chat that was deleted went on in
 * it. The two parts begin anew then, built as they were at the start, and are told once more what was seen in the other chats.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { OmegaRuntime } from "@omega/core";

type Remembering = Pick<OmegaRuntime, "curiosity" | "toolSkill">;
type Parts = { -readonly [Part in keyof Remembering]?: Remembering[Part] };

/** One thing that the parts were told, and of which chat it was. */
interface Seen {
  readonly chat: string;
  readonly tell: (parts: Parts) => void;
}

interface Memory {
  readonly build: () => Partial<Remembering>;
  readonly seen: Seen[];
  /** Every chat that the parts were told of since they were built, also when newer calls have taken the place of its own in `seen`. */
  chats: Set<string>;
  chatNow: () => string;
}

/** So many are kept for telling them once more. A hint needs a handful of calls, and the newest ones count. */
const MOST_SEEN = 1_000;

const memories = new WeakMap<OmegaRuntime, Memory>();
/** The chat that the work under way began in, for work that goes on when another one is open by then. */
const begunIn = new AsyncLocalStorage<string>();

export function remembersCalls(runtime: OmegaRuntime, build: () => Partial<Remembering>): void {
  const memory: Memory = { build, seen: [], chats: new Set(), chatNow: () => "" };
  memories.set(runtime, memory);
  listen(runtime as Parts, memory);
}

/** Which chat is open in the window of this runtime. */
export function callsAreOf(runtime: OmegaRuntime, chatNow: () => string): void {
  const memory = memories.get(runtime);
  if (memory !== undefined) memory.chatNow = chatNow;
}

/** Runs `work` that goes on beside the turns: its calls are of `chat`, whichever one is open when it makes them. */
export const callsOfChat = <T>(chat: string, work: () => T): T => begunIn.run(chat, work);

function listen(parts: Parts, memory: Memory): void {
  const { curiosity, toolSkill } = parts;
  const note = (tell: Seen["tell"]): void => {
    const chat = begunIn.getStore() ?? memory.chatNow();
    memory.chats.add(chat);
    memory.seen.push({ chat, tell });
    if (memory.seen.length > MOST_SEEN) memory.seen.shift();
  };
  if (curiosity !== undefined) {
    const observe = curiosity.observeTurn.bind(curiosity);
    curiosity.observeTurn = (turn) => {
      note((anew) => anew.curiosity?.observeTurn(turn));
      return observe(turn);
    };
  }
  if (toolSkill !== undefined) {
    const observe = toolSkill.observeToolOutcome.bind(toolSkill);
    toolSkill.observeToolOutcome = (outcome) => {
      note((anew) => anew.toolSkill?.observeToolOutcome(outcome));
      observe(outcome);
    };
  }
}

/** Forgets the calls of `chat`, and keeps those of the others. */
export function forgetCalls(runtime: OmegaRuntime, chat: string): void {
  const memory = memories.get(runtime);
  if (memory === undefined || !memory.chats.has(chat)) return;
  const { curiosity, toolSkill } = memory.build();
  const others = memory.seen.filter((seen) => seen.chat !== chat);
  const parts = runtime as Parts;
  if (parts.curiosity !== undefined) parts.curiosity = curiosity;
  if (parts.toolSkill !== undefined) parts.toolSkill = toolSkill;
  for (const { tell } of others) tell(parts);
  memory.seen.splice(0, memory.seen.length, ...others);
  memory.chats = new Set(others.map((seen) => seen.chat));
  listen(parts, memory);
}
