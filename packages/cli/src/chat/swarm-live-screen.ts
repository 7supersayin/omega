/**
 * What the screen needs to know of the swarms that work, without the modules that run them: the App is loaded before the first
 * frame, and what it does with a line is decided behind this surface (swarm-live-controls.ts).
 */

/** For the list of commands. */
export const SWARM_COMMAND = {
  name: "/swarm",
  summary: "speak to the swarms that work, add agents or start another one",
  menuText: "speak to a swarm that works, add agents to it, or start another one",
  usage: "/swarm steer <words> | /swarm add <task> | /swarm new <task> | /swarm list",
  aliases: ["/swarms"],
  acceptsArgs: true,
  category: "workflow",
  turnEffect: "command-only",
} as const;

export interface SwarmLineTaken {
  /** This goes to the model as a message; without it the line is done. */
  readonly send?: string;
}

/** What the screen has of the swarms that work. */
export interface TuiSwarmLive {
  /** The answer waits for a swarm: what is typed now goes to that swarm. */
  readonly holdsAnswer: () => boolean;
  /** Whether this line is for a swarm: `/swarm ...`, or words for an agent that works. */
  readonly isFor: (line: string) => boolean;
  /** Does what a line says that is meant for a swarm; `isAnswering`: the model writes an answer now. Undefined: it is not meant for one. */
  readonly take: (line: string, isAnswering: boolean) => SwarmLineTaken | undefined;
  /**
   * Whom words are for that are typed while the answer waits for a swarm: its `agents`, or the `swarm` itself when they ask how far
   * it is or want more agents. Undefined: Omega, who reads them after the answer. Agents cannot answer a question.
   */
  readonly whom: (text: string) => "agents" | "swarm" | undefined;
  /** Does it. `echoId`: the row of the words, below which it says who reads them. */
  readonly hears: (text: string, echoId?: string) => void;
  /** The id of the swarm with this run on the board. */
  readonly idOfRun: (runId: string) => string | undefined;
}

export function tuiSwarmLiveOf(controller: unknown): TuiSwarmLive | undefined {
  const live =
    typeof controller === "object" && controller !== null
      ? (controller as { readonly swarmLive?: unknown }).swarmLive
      : undefined;
  return typeof live === "object" &&
    live !== null &&
    typeof (live as Partial<TuiSwarmLive>).take === "function" &&
    typeof (live as Partial<TuiSwarmLive>).hears === "function"
    ? (live as TuiSwarmLive)
    : undefined;
}
