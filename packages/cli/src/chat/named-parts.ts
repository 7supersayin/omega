/**
 * The parts that the model names for a team, one agent for each. A short line for a part is enough: two hundred parts with
 * an id, a role, a scope and a criterion each are more than ten thousand words, and nobody works while they are written.
 * What is missing is filled in here, before the plan is checked, and the answers come back under the names of their parts.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import {
  societyCriterionIsMachineCheckable,
  type JsonObject,
  type JsonValue,
  type ToolDefinition,
} from "@omega/core";
import { ownField } from "../own-fields.js";
import {
  howManyAtOnce,
  MOST_AT_ONCE,
  USUAL_AT_ONCE,
  type AtOnce,
  type TeamToSeat,
} from "../society/how-many-at-once.js";
import { omegaWrote } from "./request-lines.js";

/**
 * Whether a part that names `files` gets a copy of the folder and writes them. Until then such a part is not started, and
 * the model hears why ({@link cannotWriteYet}).
 */
export const AGENTS_WRITE: boolean = !isTheHomeFolder();

/** In the home folder agents only read: a copy of it would have to hold everything that a person owns. */
function isTheHomeFolder(): boolean {
  try {
    return realpathSync(process.cwd()) === realpathSync(homedir());
  } catch {
    return false;
  }
}

/** What the agents of a team may do, for the model: in the description of the tool and in the facts about agents. */
export const THEY_READ =
  "They read files, search the folder and the web, compare and answer" +
  (AGENTS_WRITE
    ? ". A part that names `files` writes them: all at the same time, no file in two parts, and the person says yes once to " +
      "all files at the end; then you connect the parts, run the tests and repair. "
    : "; they change no files and run no commands, so what has to be written you write yourself from their answers. ");

const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const textAt = (part: JsonObject, name: string): string | undefined => {
  const text = ownField(part, name);
  return typeof text === "string" && text.trim() !== "" ? text.trim() : undefined;
};

/** What the model reads about the parts. The other fields are for a part that waits for another one, or that is checked. */
const PART_FIELDS: Readonly<Record<string, string>> = {
  goal: "What this agent does, in one short line of at most fifteen words. What holds for all of them stands in `task`.",
  id: "Only for a part that another one waits for.",
  role: "Leave it out: an agent that looks and reads (`explore`).",
  independent: "Leave it out.",
  scope: "Leave it out.",
  dependsOn:
    "The ids of the parts whose answers this one needs. Without it the part begins at once.",
  successCriterion:
    'Leave it out, or the word "exactly" and the words in quotes that must stand in the answer.',
};

/** The schema of the call with parts that need nothing but their goal, and with the number of agents at the same time. */
export function schemaOfParts(
  schema: ToolDefinition["inputSchema"],
): ToolDefinition["inputSchema"] {
  const properties = ownField(schema, "properties");
  const children = isObject(properties) ? ownField(properties, "children") : undefined;
  const items = isObject(children) ? ownField(children, "items") : undefined;
  const fields = isObject(items) ? ownField(items, "properties") : undefined;
  if (!isObject(properties) || !isObject(children) || !isObject(items) || !isObject(fields))
    return schema;
  const files: JsonObject = {
    type: "array",
    items: { type: "string", minLength: 1 },
    description: AGENTS_WRITE
      ? "The files that this agent writes, and no other one. Without it the agent only reads."
      : "Leave it out: agents of a team cannot write files yet.",
  };
  const described = Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [
      name,
      isObject(field) && PART_FIELDS[name] !== undefined
        ? { ...field, description: PART_FIELDS[name] }
        : field,
    ]),
  );
  return {
    ...schema,
    properties: {
      ...properties,
      children: {
        ...children,
        description:
          "One entry for each agent, as many as the person asked for or as the work has parts: 2 or 2,000. " +
          "Do not combine it with depth, roles or maxAgents.",
        items: { ...items, properties: { ...described, files }, required: ["goal"] },
      },
      atOnce: {
        type: "integer",
        minimum: 1,
        description: `The number of agents that the person named (200 for "use 200 agents"); up to ${MOST_AT_ONCE} of them then work at the same time. Without one leave it out.`,
      },
      name: {
        type: "string",
        maxLength: 60,
        description:
          'Two or three words for what this team does, such as "checkout" or "twelve languages": the person sees it as its name.',
      },
    },
  };
}

/** How many agents the person wants at the same time, if the call says so. */
export function askedAtOnce(input: unknown): number | undefined {
  const asked = isObject(input) ? ownField(input, "atOnce") : undefined;
  return typeof asked === "number" && Number.isFinite(asked) && asked >= 1 ? asked : undefined;
}

/** How many agents of this call will work at the same time, and why that many: for a question before they start. */
export function atOnceOfCall(
  call: unknown,
  chat: Pick<TeamToSeat, "hasMoneyLimit" | "isOnThisComputer"> = {},
): AtOnce {
  const lists = ["children", "roles"].map((name) => (isObject(call) ? ownField(call, name) : []));
  const parts = Math.max(...lists.map((list) => (Array.isArray(list) ? list.length : 0)));
  return howManyAtOnce({ ...chat, parts, asked: askedAtOnce(call) });
}

/** A word that asks for no check: there is nothing to look for in the answer. */
const NO_CHECK = "answered";

/** The call as the team's plan needs it: every part whole, and without {@link askedAtOnce}, which is no part of the plan. */
export function withWholeParts(input: JsonObject): JsonObject {
  const { atOnce: _atOnce, ...call } = input;
  const given = ownField(call, "children");
  if (!Array.isArray(given)) return call;
  const goals = given.map((part) => (isObject(part) ? textAt(part, "goal") : undefined));
  const same = new Map<string, number>();
  for (const goal of goals) if (goal !== undefined) same.set(goal, (same.get(goal) ?? 0) + 1);
  const nth = new Map<string, number>();
  const taken = new Set(given.flatMap((part) => (isObject(part) ? [textAt(part, "id")] : [])));
  const freeId = (place: number): string => {
    let id = `part-${place + 1}`;
    while (taken.has(id)) id += "-b";
    taken.add(id);
    return id;
  };
  const children = given.map((part, place): JsonValue => {
    const goal = goals[place];
    if (!isObject(part) || goal === undefined) return part; // the plan's own check says what is wrong with it
    const id = textAt(part, "id") ?? freeId(place);
    const waitsFor = ownField(part, "dependsOn");
    const waits = Array.isArray(waitsFor) && waitsFor.length > 0;
    const criterion = textAt(part, "successCriterion");
    const isChecked = criterion !== undefined && societyCriterionIsMachineCheckable(criterion);
    // Ten agents for ten ideas have the same goal: each is told that it is one of them.
    const times = same.get(goal)!;
    const mine = (nth.get(goal) ?? 0) + 1;
    nth.set(goal, mine);
    const lines = [
      goal,
      ...(times > 1 && textAt(part, "id") === undefined
        ? [`(Agent ${mine} of ${times} with this goal; the others answer on their own.)`]
        : []),
      // A goal in words is no check, and the plan was sent back for it with all its parts.
      ...(criterion !== undefined && !isChecked ? [`It is done when: ${criterion}`] : []),
    ];
    const files = filesOf(part);
    const scope = files.length > 0 ? files : ownField(part, "scope");
    const { files: _files, ...rest } = part;
    return {
      ...rest,
      id,
      goal: lines.join("\n"),
      role: ownField(part, "role") ?? (files.length > 0 ? "implement" : "explore"),
      independent: !waits,
      scope: Array.isArray(scope) && scope.length > 0 ? scope : [id],
      successCriterion: isChecked ? criterion : NO_CHECK,
    };
  });
  return { ...call, children };
}

const filesOf = (part: JsonObject): string[] => {
  const files = ownField(part, "files");
  return (Array.isArray(files) ? files : []).filter(
    (file): file is string => typeof file === "string" && file.trim() !== "",
  );
};

/** Whether an agent of this call writes files. */
export function agentsWrite(given: JsonObject): boolean {
  const parts = ownField(given, "children");
  return AGENTS_WRITE && Array.isArray(parts) && parts.some((part) => isObject(part) && filesOf(part).length > 0);
}

/** Why nothing is started: parts are to write files, and no agent of a team can. Undefined when none is. */
export function cannotWriteYet(given: JsonObject): string | undefined {
  const parts = ownField(given, "children");
  const writers = (Array.isArray(parts) ? parts : []).filter(
    (part) => isObject(part) && filesOf(part).length > 0,
  ).length;
  if (AGENTS_WRITE || writers === 0) return undefined;
  return (
    `Nothing was started. ${writers} of the ${(parts as readonly unknown[]).length} parts name files to write, and agents of a team ` +
    "cannot write yet. Give each part something to read, compare or work out, without `files`, and write the files yourself."
  );
}

/** What a helper reads above its own part: a short goal says little without what all the parts are for. */
export const FOR_ALL_PARTS = omegaWrote(
  "All the agents of this team work for this request. You do only your own part of it, which stands below:",
);

/** What every part is for, when the call says it and does not only repeat the parts. */
export function whatItIsFor(given: JsonObject): string | undefined {
  const parts = ownField(given, "children");
  return Array.isArray(parts) && parts.length > 1 ? textAt(given, "task") : undefined;
}

const BETWEEN = "\n---\n";
/** So much of a goal stands above its answer. */
const NAME_CHARS = 120;

/**
 * The answers one behind the other in the order of the parts, each under the name of its part. Without the names nobody can
 * tell which of two hundred answers is whose. Undefined when the parts are not named or none has answered.
 */
export function answersByPart(
  input: JsonObject,
  answers: ReadonlyMap<string, string>,
): string | undefined {
  const parts = ownField(input, "children");
  if (!Array.isArray(parts) || parts.length < 2) return undefined;
  const named = parts.flatMap((part, place) => {
    const id = isObject(part) ? textAt(part, "id") : undefined;
    const answer = id === undefined ? undefined : answers.get(id)?.trim();
    if (!isObject(part) || answer === undefined || answer === "") return [];
    const [goal = ""] = (textAt(part, "goal") ?? "").split("\n");
    const name = goal.length > NAME_CHARS ? `${goal.slice(0, NAME_CHARS - 1).trimEnd()}…` : goal;
    return [`[Part ${place + 1}: ${name}]\n${answer}`];
  });
  return named.length === 0 ? undefined : named.join(BETWEEN);
}

/** Of a list that names every part so many stay; the numbers count all of them. */
const LISTED = 40;

/**
 * A large team's result without the lists that say of every part that it went well: 200 short answers were 8 KB, and what
 * stood around them 88 KB, which the chat then paid for again with every step. What did not go well stays.
 */
export function withoutGoodLists(result: JsonValue): JsonValue {
  if (!isObject(result)) return result;
  const short: { [name: string]: JsonValue } = { ...result };
  const keep = (name: string, isGood: (one: JsonObject) => boolean): void => {
    const list = ownField(result, name);
    if (Array.isArray(list) && list.length > LISTED)
      short[name] = list.filter((one) => !isObject(one) || !isGood(one));
  };
  keep("criterionChecks", (one) => ownField(one, "satisfied") === true);
  keep("completedMemberResults", (one) => ownField(one, "status") === "succeeded");
  for (const name of ["admission", "roleFormation"]) {
    const object = ownField(result, name);
    if (!isObject(object)) continue;
    short[name] = Object.fromEntries(
      Object.entries(object).filter(([, value]) => !Array.isArray(value) || value.length <= LISTED),
    );
  }
  return short;
}

/** Behind the first words of the tool's description: when to use it, and how the parts are named. */
export const MANY_AGENTS_IN_WORDS =
  "When the person asks for a number of agents, for as many as possible, for a swarm, " +
  "or names the things to look at, name one part for each agent in `children`. Only `goal` is needed, one short line; what all of " +
  "them have to know stands once in `task`. " +
  `Each part gets an agent of its own. ${USUAL_AT_ONCE} work at the same time, up to ${MOST_AT_ONCE} with \`atOnce\`: the number the person named. The next ones begin as places ` +
  `get free. ${THEY_READ}When the work has ` +
  "fewer real parts than agents were asked for, name the parts it has and tell the person the number. Small work, and steps that wait " +
  "for each other, you do yourself. Without `children` two to five parts are thought up first, which takes longer. The " +
  "result holds the answer of each part. ";

/**
 * In a larger team nobody asks another one. Each helper was told the names of all the others, twice, and no two of them the
 * same: of two hundred, every request was half as long again, and no provider could keep a word of it for the next one.
 */
export const MOST_WHO_ASK_EACH_OTHER = 8;
