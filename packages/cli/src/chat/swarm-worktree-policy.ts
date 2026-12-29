/**
 * Whether the agents of a swarm that write get git worktrees of their own, as the person sets it: `OMEGA_SWARM_WORKTREE`
 * for one start, or `swarmWorktree` in the chat settings. The variable wins, and without either it is `auto`.
 *
 * A value that is none of the three is never taken for one of them: agents that write do not start until it is put right,
 * because a guess could give them a shell, or take the worktrees away that somebody counts on.
 */
import type { SocietyWorktreePolicy } from "../society/society-worktrees.js";

export const OMEGA_SWARM_WORKTREE_ENV = "OMEGA_SWARM_WORKTREE" as const;
/** Its name in the chat settings. */
export const SWARM_WORKTREE_KEY = "swarmWorktree" as const;

/**
 * - `auto`: every agent that writes, as soon as two of them do, or another swarm writes in the same repository.
 * - `always`: every agent that writes, also one alone.
 * - `off`: none. They write into one copy of the folder together, and run no commands.
 */
export const SWARM_WORKTREE_SETTINGS = ["auto", "always", "off"] as const;
export type SwarmWorktreeSetting = (typeof SWARM_WORKTREE_SETTINGS)[number];

const POLICIES: Readonly<Record<SwarmWorktreeSetting, SocietyWorktreePolicy>> = {
  auto: "auto",
  always: "per-agent",
  off: "none",
};

/** Who set it. */
export type SwarmWorktreeSource = "environment" | "settings" | "default";

export type SwarmWorktreeChoice =
  | {
      readonly ok: true;
      readonly setting: SwarmWorktreeSetting;
      readonly policy: SocietyWorktreePolicy;
      readonly from: SwarmWorktreeSource;
    }
  /** `why` says what is wrong and where, and never the value: it could be anything. */
  | { readonly ok: false; readonly why: string; readonly from: SwarmWorktreeSource };

export const isSwarmWorktreeSetting = (value: unknown): value is SwarmWorktreeSetting =>
  SWARM_WORKTREE_SETTINGS.some((setting) => setting === value);

/** Stands in the settings for a value that is none of the three, which could be anything and is shown nowhere. */
const NOT_VALID = "not valid";

/** What the settings keep of the value in a file, for {@link resolveSwarmWorktreePolicy}. */
export const swarmWorktreeAsRead = (value: unknown): string =>
  isSwarmWorktreeSetting(value) ? value : NOT_VALID;

/** `configured` is `swarmWorktree` of the chat settings. An empty variable counts as not set. */
export function resolveSwarmWorktreePolicy(
  env: Readonly<Record<string, string | undefined>>,
  configured?: string,
): SwarmWorktreeChoice {
  const set = env[OMEGA_SWARM_WORKTREE_ENV]?.trim();
  if (set !== undefined && set !== "") return chosen(set, "environment");
  return configured === undefined ? chosen("auto", "default") : chosen(configured, "settings");
}

function chosen(value: string, from: SwarmWorktreeSource): SwarmWorktreeChoice {
  if (isSwarmWorktreeSetting(value))
    return { ok: true, setting: value, policy: POLICIES[value], from };
  const where =
    from === "environment" ? OMEGA_SWARM_WORKTREE_ENV : `"${SWARM_WORKTREE_KEY}" in the settings`;
  return { ok: false, why: `${where} must be auto, always or off.`, from };
}

const MEANS: Readonly<Record<SwarmWorktreeSetting, string>> = {
  auto: "auto, one each when several write",
  always: "always, one for each that writes",
  off: "off, they share one copy",
};

const CHANGED_BY: Readonly<Record<SwarmWorktreeSource, string>> = {
  environment: `set by ${OMEGA_SWARM_WORKTREE_ENV}`,
  settings: `set by ${SWARM_WORKTREE_KEY} in the chat settings`,
  default: `${SWARM_WORKTREE_KEY} in ~/.omega/config.json changes it`,
};

/** The row of `/settings`: what is in force, and what set it or changes it. */
export const swarmWorktreeForPerson = (choice: SwarmWorktreeChoice): string =>
  choice.ok
    ? `agent worktrees: ${MEANS[choice.setting]} · ${CHANGED_BY[choice.from]}`
    : `agent worktrees: ${choice.why} No agent that writes starts until then.`;
