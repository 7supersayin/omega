/**
 * What the chat itself knows of its agents, for the model and for the question before many of them start. It hears the
 * same reports as the board on the screen and counts them with the same rows (`tui/team-boards.ts`), without the texts: a
 * chat in lines has no board, and the board of the screen is not there yet when a tool answers.
 */
import type {
  JsonObject,
  JsonValue,
  OmegaRuntime,
  RunOutput,
  SocietyTreeStreamEvent,
  ToolDefinition,
} from "@omega/core";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { ownField } from "../own-fields.js";
import { currentHelper, type TeamWatchEvent } from "../society/member-watch.js";
import { agentsNamedIn } from "./agents-wished.js";
import { agentsWished, TASK_TREE_ORCHESTRATION_TOOL_NAMES } from "./approval-orchestration.js";
import { widthForParts } from "./delegate-society-wiring.js";
import { agentsWrite } from "./named-parts.js";
import { NOBODY, numbersOf, swarmForModel, swarmTold, type SwarmNumbers } from "./swarm-numbers.js";
import type { SwarmPrice } from "./swarm-question.js";
import { TeamPlaces } from "./team-folder.js";
import { TeamBoards } from "./tui/team-boards.js";
import { couldNotDo, firstSentence } from "./tui/team-words.js";
import type { TuiEventHandlers } from "./tui/types.js";

/** Tools that start agents, or tell of those that were started. */
const STARTS: ReadonlySet<string> = new Set([
  ...TASK_TREE_ORCHESTRATION_TOOL_NAMES,
  "start_background_task",
  "wide_research",
]);

const TASK_CHARS = 400;

/** Whether the text says all of its work was done is decided from it, so that sentence is kept, and nothing else of it. */
const shorter = (text: string): string =>
  couldNotDo(text) ?? firstSentence(text).slice(0, TASK_CHARS);

/** The report without its long texts; undefined when it changes no number. */
function lean(event: TeamWatchEvent): TeamWatchEvent | undefined {
  switch (event.kind) {
    case "step":
    case "step-end":
    case "asks":
      return undefined;
    // Who waits for the answer of another agent does not work meanwhile.
    case "ask":
      return { ...event, question: "", context: "" };
    case "ask-end":
      return { ...event, question: "", context: "", reply: "" };
    case "result":
      return { ...event, text: shorter(event.text) };
    case "lane":
      return { ...event, task: event.task.slice(0, TASK_CHARS) };
    case "lane-end":
      return event.how === "done" ? { ...event, text: shorter(event.text) } : event;
    default:
      return event;
  }
}

export class SwarmOfChat {
  /** `price` is what the question before many agents says about money. */
  constructor(readonly price?: SwarmPrice) {}
  /** Whether a team works under a limit of money: then fewer of them work at the same time. The team's own answer to it. */
  hasMoneyLimit: () => boolean = () => false;
  /** Whether agents of a team called with these arguments change files. */
  agentsWrite: (args: JsonObject) => boolean = agentsWrite;
  /** The folders in which agents write when the chat was started in the home folder. */
  readonly places = new TeamPlaces(() => this.personSaid);
  /** Whether the person is asked about files before they come into a folder. */
  filesAsk = true;

  private wish = { text: "", at: 0 };
  /** What the person wrote last. A turn that Omega takes by itself goes on with it. */
  private personSaid = "";
  /** The agents of that message which began before such a turn. */
  private givenBefore = 0;
  private boards = this.newBoards();
  /** What the person has said yes to in this chat: so many agents for one message. */
  private allowed = 0;
  /** The same for agents that write files: a yes to some that only read is none for them. */
  private allowedToWrite = 0;
  private chat?: string;
  /** Whether they said it for this message. */
  saidYes = false;
  /** Calls of which the person let only the first ten agents start, with the number that was asked for. */
  private readonly cut = new Map<string, number>();
  /** Agents of calls that were allowed and have not answered yet, by call. */
  private readonly starting = new Map<string, number>();

  private newBoards(): TeamBoards {
    return new TeamBoards(() => this.wish);
  }

  /** A message is sent. `text` is what the person wrote, empty for one that Omega sends itself. */
  messageBegan(text: string, chat?: string): void {
    // Another chat was opened: what was allowed in the one before is not allowed here.
    if (chat !== this.chat) [this.allowed, this.allowedToWrite] = [0, 0];
    if (chat !== undefined) this.chat = chat;
    // When a swarm ends Omega goes on by itself: what the person said to agents holds until they write again, and so does the count.
    if (text === "") this.givenBefore = this.withMore(0);
    else {
      this.givenBefore = 0;
      this.personSaid = text;
      this.refused = Number.POSITIVE_INFINITY;
    }
    this.boards.messageEnded("ended", undefined);
    this.boards.sent();
    this.wish = { text, at: Date.now() };
    this.saidYes = false;
    this.starting.clear();
    this.cut.clear();
    this.boards.messageBegan();
  }

  private tellScreen?: (event: TeamWatchEvent) => void;

  /** `handlers`, of which this hears what they are told of agents. */
  hears<Handlers extends Pick<TuiEventHandlers, "onSocietyBoardEvent" | "onTeamWatch">>(
    handlers: Handlers,
  ): Handlers {
    this.tellScreen = (event) => handlers.onTeamWatch?.(event);
    return {
      ...handlers,
      onSocietyBoardEvent: (event: SocietyBoardEvent) => {
        this.event(event);
        handlers.onSocietyBoardEvent?.(event);
      },
      onTeamWatch: (event: TeamWatchEvent) => {
        this.watch(event);
        handlers.onTeamWatch?.(event);
      },
    };
  }

  event(event: SocietyBoardEvent | SocietyTreeStreamEvent): void {
    if (event.kind !== "agent.task.progress") this.boards.event(event as SocietyBoardEvent);
  }

  watch(event: TeamWatchEvent): void {
    const kept = lean(event);
    if (kept !== undefined) this.boards.watch(kept);
  }

  /** The agents of this message, or of the background tasks that still work; undefined while there are none. */
  get numbers(): SwarmNumbers | undefined {
    const { running } = this.boards;
    return running?.exists === true ? numbersOf(running) : undefined;
  }

  /** What an agent of this chat used on average, once three have ended. */
  get usedByOne(): { readonly tokens: number; readonly usd: number | undefined } | undefined {
    let [tokens, usd, agents]: [number, number | undefined, number] = [0, 0, 0];
    for (const board of this.boards.boards)
      for (const one of board.helpers.values()) {
        if (one.end === undefined || one.tokens === undefined || one.tokens.unknown > 0) continue;
        agents += 1;
        tokens += one.tokens.input + one.tokens.output;
        usd = usd === undefined || one.tokens.usd === undefined ? undefined : usd + one.tokens.usd;
      }
    return agents < 3
      ? undefined
      : { tokens: tokens / agents, usd: usd === undefined ? undefined : usd / agents };
  }

  /**
   * How many of `parts` agents of one call would work at the same time now. It has to be the function that the team itself
   * uses: the question says this number before they start. `args` is the call.
   */
  widthOf: (parts: number, args: JsonObject) => number = (parts) =>
    widthForParts(parts, this.hasMoneyLimit());

  /** How many agents this message has once `more` have begun: what is under way counts, or two calls at once count as one. */
  withMore(more: number): number {
    const starting = [...this.starting.values()].reduce((sum, one) => sum + one, 0);
    return this.givenBefore + this.given + starting + more;
  }

  /** The agents of this message that have a task, those too that wait for their turn. */
  get given(): number {
    return this.boards.message?.helpers.size ?? 0;
  }

  isAllowed(agents: number, isToWrite = false): boolean {
    return agents <= (isToWrite ? this.allowedToWrite : Math.max(this.allowed, this.allowedToWrite));
  }

  /** The person said no to so many agents for this message, or to more of them. */
  refuse(agents: number): void {
    this.refused = Math.min(this.refused, agents);
  }

  /** Whether they said no to agents for this message at all. */
  get saidNo(): boolean {
    return this.refused !== Number.POSITIVE_INFINITY;
  }

  isRefused(agents: number): boolean {
    return agents >= this.refused;
  }
  private refused = Number.POSITIVE_INFINITY;

  /**
   * One question at a time: several calls of one answer come at once, and what is said to the first one decides about the
   * others. Comes back with the way to end this one; whoever waits looks again whether it still has to ask.
   */
  asksNow(): () => void {
    let end = (): void => undefined;
    const question = new Promise<void>((resolve) => {
      end = () => {
        if (this.question === question) this.question = undefined;
        resolve();
      };
    });
    this.question = question;
    return end;
  }
  question: Promise<void> | undefined;

  /** The person said yes to so many agents in all. */
  allow(agents: number, isToWrite = false): void {
    if (isToWrite) this.allowedToWrite = Math.max(this.allowedToWrite, agents);
    else this.allowed = Math.max(this.allowed, agents);
    this.saidYes = true;
  }

  /** The person let only the first agents of the call `id` start, of `asked` in all. */
  startsSome(id: string | undefined, asked: number): void {
    if (id !== undefined) this.cut.set(id, asked);
    this.saidYes = true;
    const event: TeamWatchEvent = { kind: "first-only", at: Date.now(), asked };
    this.watch(event);
    this.tellScreen?.(event);
  }

  /** The call `id` may start `agents` now. */
  starts(id: string | undefined, agents: number): void {
    if (id !== undefined) this.starting.set(id, agents);
  }

  /** It was allowed here and then refused: none of its agents begins. */
  startsNone(id: string | undefined): void {
    if (id !== undefined) this.starting.delete(id);
  }

  /** `tools` as they are; those that start agents say first in their answer how many worked. */
  tellsIn(tools: readonly ToolDefinition[]): ToolDefinition[] {
    return tools.map((tool) => (STARTS.has(String(tool.name)) ? this.tells(tool) : tool));
  }

  private tells(tool: ToolDefinition): ToolDefinition {
    return {
      ...tool,
      execute: async (input, context) => {
        const id = callIdOf(input, context);
        try {
          return this.withNumbers(
            await tool.execute(input, context),
            id === undefined ? undefined : this.cut.get(id),
          );
        } finally {
          if (id !== undefined) this.starting.delete(id);
        }
      },
    };
  }

  private withNumbers(result: JsonValue, asked?: number): JsonValue {
    if (result === null || typeof result !== "object" || Array.isArray(result)) return result;
    const some =
      asked === undefined
        ? {}
        : {
            firstOnly: `The person let only the first ones of ${asked} start. Tell them what these found and cost, and ask before you start the others.`,
          };
    // First: a long result is cut at its end. A call that started nobody says that too.
    return { agents: { ...swarmForModel(this.numbers ?? this.nobody), ...some }, ...result };
  }

  private get nobody(): SwarmNumbers {
    const wished = agentsWished(this.wish.text);
    return wished === undefined ? NOBODY : { ...NOBODY, wished };
  }

  /** One true line under an answer that names more agents than there were. */
  endsTrue(runtime: OmegaRuntime): void {
    const run = runtime.run.bind(runtime);
    runtime.run = async (agent, input, options) => {
      const output = await run(agent, input, options);
      return currentHelper() === undefined ? this.withTrueLine(output) : output;
    };
  }

  withTrueLine<Output extends Pick<RunOutput, "content">>(output: Output): Output {
    const { content } = output;
    // An answer in JSON is for a program.
    if (typeof content !== "string" || /^\s*[{[]/u.test(content)) return output;
    const board = this.boards.message;
    const { nobody } = this;
    const line = trueLine(
      content,
      board?.exists === true ? numbersOf(board) : nobody.wished === undefined ? undefined : nobody,
    );
    return line === undefined ? output : { ...output, content: `${content.trimEnd()}\n\n${line}` };
  }
}

function callIdOf(input: unknown, context: unknown): string | undefined {
  for (const from of [context, input]) {
    const id = from !== null && typeof from === "object" ? ownField(from, "callId") : undefined;
    if (typeof id === "string") return id;
  }
  return undefined;
}

/** Words with which an answer says of agents that they worked. */
const HAVE_WORKED =
  /\b(?:used|using|ran|running|launched|started|spawned|deployed|sent|work(?:s|ed|ing)?|completed|finished|coordinated|budget)\b/iu;
/** The sentence says itself that this many were only asked for. */
const ONLY_ASKED =
  /\b(?:asked|requested|wanted|instead|not|couldn['’]t|cannot|can['’]t|rather|only|but|up to|limit)\b/iu;

/** What stands under `answer` when it names more agents than worked on this message. */
export function trueLine(answer: string, numbers: SwarmNumbers | undefined): string | undefined {
  if (numbers === undefined) return undefined;
  // Who has not begun yet comes too, as long as the message goes on.
  const some = numbers.agents + numbers.toCome;
  const said = answer.replace(/^\s*(```|~~~)[\s\S]*?^\s*\1/gmu, "");
  const isUntrue = said.split(/(?<=[.!?])\s|\n/u).some((sentence) => {
    if (!agentsNamedIn(sentence).some((count) => count > some)) return false;
    return HAVE_WORKED.test(sentence) && !ONLY_ASKED.test(sentence.replace(/\bbudget\b.*/iu, ""));
  });
  return isUntrue ? `What really ran: ${swarmTold(numbers)}` : undefined;
}
