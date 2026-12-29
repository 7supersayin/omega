/**
 * Shared architectural contract, craft bar, sibling-map, and post-swarm verification guidance for
 * parallel writing teams (`writing-team.ts`, `named-parts.ts`, and `agent-work.ts`).
 *
 * Parallel writers work concurrently. In a git repository each has a worktree of its own, runs commands there and sends
 * messages to the others; elsewhere they share one copy, without commands and messages. Nobody waits for an answer
 * (`askMember: false`), so output quality depends on three levers either way:
 *  1. The coordinator puts an explicit shared contract in `task` BEFORE spawning writers.
 *  2. Every writer sees its sibling file map, honors the shared contract strictly, and writes
 *     complete production-grade code (never stubs or toy placeholders).
 *  3. Once files land in the folder, the coordinator resolves reported integration issues, wires
 *     the entrypoint, and verifies inside the workspace (plus live browser checks for web/UI apps).
 */
import { omegaWrote } from "./request-lines.js";

/** Static heading placed above the sibling file map inside a writing agent's objective. */
export const SIBLING_MAP_HEADING = omegaWrote(
  "Other files being written in parallel by this team (read-only reference — match their paths and never write them):",
);

/** Static line prefix for each sibling's files (pairs with `ChatLines` line-prefix matching). */
export const SIBLING_FILES_PREFIX = omegaWrote("Sibling files:");

/** Static line prefix for each sibling's short role line (pairs with `ChatLines` line-prefix matching). */
export const SIBLING_GOAL_PREFIX = omegaWrote("Sibling role:");

/** Teams larger than this omit per-sibling maps so 50–200 agent swarms pay zero extra token overhead. */
export const MAX_SIBLING_MAP_WRITERS = 32;

/** Character cap for the generated sibling map block per writer. */
export const MAX_SIBLING_MAP_CHARS = 2_400;

/** Per-goal display cap inside the sibling map. */
const MAX_SIBLING_GOAL_CHARS = 96;

export interface WritingPartSummary {
  readonly id: string;
  readonly goal: string;
  readonly files: readonly string[];
}

/**
 * Compact, deterministic sibling module map injected into each parallel writer's objective.
 * Gives every writer exact sibling file paths and short roles without bloating very large swarms.
 */
export function siblingMapForWriter(
  current: Pick<WritingPartSummary, "id">,
  writers: readonly WritingPartSummary[],
): string | undefined {
  if (writers.length < 2 || writers.length > MAX_SIBLING_MAP_WRITERS) return undefined;
  const siblings = writers.filter((one) => one.id !== current.id && one.files.length > 0);
  if (siblings.length === 0) return undefined;
  const lines: string[] = [SIBLING_MAP_HEADING];
  let used = SIBLING_MAP_HEADING.length;
  for (const sibling of siblings) {
    const fileLine = `${SIBLING_FILES_PREFIX} ${sibling.files.join(", ")}`;
    const firstGoalLine = (sibling.goal.split("\n")[0] ?? "").trim();
    const shortGoal =
      firstGoalLine.length > MAX_SIBLING_GOAL_CHARS
        ? `${firstGoalLine.slice(0, MAX_SIBLING_GOAL_CHARS - 1).trimEnd()}…`
        : firstGoalLine;
    const goalLine = shortGoal === "" ? undefined : `${SIBLING_GOAL_PREFIX} ${shortGoal}`;
    const added = fileLine.length + 1 + (goalLine === undefined ? 0 : goalLine.length + 1);
    if (used + added > MAX_SIBLING_MAP_CHARS) break;
    lines.push(fileLine);
    if (goalLine !== undefined) lines.push(goalLine);
    used += added;
  }
  return lines.length > 1 ? lines.join("\n") : undefined;
}

/**
 * Schema description for `delegate_to_society`'s `task` field (`named-parts.ts`).
 * Steers the coordinator to specify a complete shared architecture & module contract in `task`.
 */
export const TASK_CONTRACT_DESCRIPTION =
  "Shared goal and architecture contract read by every agent. For writing teams, put the complete shared " +
  'technical spec here BEFORE splitting files: runtime and module format (e.g. ES modules with `<script type="module">`), ' +
  "coordinate/unit conventions and shared state shapes, dependency loading strategy (prefer self-contained modules or " +
  "verified local/importmap packages — never unverified bare specifiers or fragile external URLs), exact file layout, and " +
  "exact exported symbol names and signatures each file provides and consumes.";

/**
 * Tool-description guidance for writing parts (`writing-team.ts`: `PARTS_THAT_WRITE`).
 */
export const PARTS_THAT_WRITE_GUIDANCE =
  "A part that names `files` writes them, side by side with the others; a part without `files` only reads. " +
  "Cut the work so that no file stands in two parts, one file for each part where that is possible, and keep shared entrypoint wiring clear. " +
  "Where two or more of them write in a git repository, each works in a git worktree of its own. Where this computer can keep commands inside it, they run commands and tests there. " +
  "They send each other messages, but none sees the files of the others. Elsewhere they share one copy, run no commands and cannot ask each other. " +
  "So always put the complete shared contract in `task`: runtime and module format, " +
  "coordinate/unit and state conventions, dependency strategy (prefer self-contained zero-dependency modules or verified local/importmap " +
  "packages over unverified bare imports or external CDNs), and the exact exported symbol names and signatures each file offers to the others. " +
  "Match the requested visual and engineering fidelity: for realistic 3D, simulation, or interactive visual builds, architect a genuine 3D " +
  "WebGL/WebGL2 pipeline with lighting, shaders/materials, articulated geometry, physics, audio, and HUD rather than crude 2D rectangles or toy placeholders. " +
  "Their files come into the folder together at the end. Then it is your turn to finish any failed or unchanged parts, " +
  "fix any reported `integrationIssues`, connect the entrypoint, verify syntax and imports inside the project folder (never copy files to `/tmp`), " +
  "run tests or live browser checks, and repair what fails. ";

/**
 * System-instruction paragraph appended to `# Agents` (`agent-work.ts`) for high-craft multi-agent builds.
 */
export const WRITING_TEAM_CRAFT_INSTRUCTIONS =
  "Before launching writing agents on a multi-file build or upgrade, inspect existing files inside the target project folder " +
  "(when scaffolding or building a project subfolder from the home folder, go straight to `folder` or `newFolder` without " +
  "listing `~` or personal folders like `Desktop`, `Documents`, or `Downloads` unless the person explicitly asks to inspect them) " +
  "and write a concrete shared " +
  'architecture contract into `task`: exact module format (e.g. ES modules with `<script type="module">`), coordinate system and shared ' +
  "state shapes, exact file layout, exact exported symbol names and signatures per file, and a reliable dependency strategy (self-contained " +
  "code or verified local/importmap dependencies — never unverified bare specifiers or unreachable external URLs). Match the ambition of " +
  "the request: when asked for a realistic, 3D, or high-craft visual app or game (even when upgrading an earlier 2D prototype), build a real " +
  "3D WebGL/WebGL2 architecture with perspective camera, dynamic lighting and shadows, procedural shaders or textures, articulated 3D geometry, " +
  "physics, atmosphere/particles, procedural Web Audio, and crisp HUD rather than flat 2D boxes or placeholder stubs. After agents finish, " +
  "complete any `notDone` or unchanged parts with real implementations (never stubs), resolve every reported integration issue, wire the " +
  "entrypoint cleanly, verify syntax and imports inside the project folder (never copy files to `/tmp` or outside the workspace), and for " +
  "web/visual apps verify live runtime execution and rendering (using browser tools with a screenshot when available) so there are zero " +
  "console, import, or 404 errors before reporting done.";

/**
 * Role framing for each parallel writing agent (`writing-team.ts`: `WRITER`).
 */
export const WRITER_ROLE_GUIDANCE =
  "You are one of several agents building a cohesive software project in parallel. You own only your assigned files; " +
  "other agents write the remaining modules at the same time against the shared contract in the task. " +
  "Inspect relevant existing project files first when updating an existing codebase. " +
  "Follow the shared contract strictly (exact module format, coordinate/unit conventions, state schema, and exact exported symbol names " +
  "and signatures) so sibling modules integrate without mismatches. " +
  "Deliver complete, production-grade, working code — never write stubs, empty placeholder exports, `TODO` shortcuts, or crude toy " +
  "approximations. When building 3D, graphics, physics, AI, audio, or UI modules, craft real depth, lighting/shading, geometry, dynamics, " +
  "and responsive polish matching the requested quality bar. " +
  "Use only valid relative imports (e.g. `./physics.js`) or dependencies explicitly declared in the shared contract — never invent " +
  "unverified bare module specifiers or depend on unreachable external URLs. " +
  "When you are done, report concisely: (1) exact files written, (2) exact exported symbols and signatures, (3) sibling imports expected, " +
  "and (4) any integration wiring note for the coordinator.";

/**
 * Static operational note appended inside `noteForWriter` (passed through `omegaWrote` by the member runner).
 */
export const WRITER_QUALITY_NOTE =
  "Write complete, self-contained, syntax-clean files with your file tools; text in your answer reaches nobody's folder. " +
  "Match every exported symbol and relative import path to the shared task contract and sibling file map, with zero stubs or placeholders. " +
  "You cannot run commands: integration and verification run once all parts land together.";

/**
 * Post-swarm next-step guidance (`writing-team.ts`: `whatNext`).
 */
export const POST_SWARM_INTEGRATION_GUIDANCE =
  "The rest is your work: check every module's exports against its callers, fix any reported `integrationIssues`, " +
  'wire the entrypoint (such as `index.html` with `<script type="module">` or root module) so every new module runs, ' +
  "verify syntax and imports inside the project folder (e.g. `node --check <file>` or the project's build/test command — " +
  "never copy files to `/tmp` or outside the workspace), and for web/visual apps smoke-test the live page locally " +
  "(checking zero console/page/404 errors and real rendered output) and repair anything that fails.";
