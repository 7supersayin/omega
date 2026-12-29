/**
 * What a call of `delegate_to_society` says about its parts before anybody has begun one: their ids, what each asks for and the
 * file it is about. The screen gives every agent its name from it at the start, so none is called something else later, and it
 * knows how many parts there are in each folder. Texts go out whole: they are cleaned and cut where they are shown.
 */
import { ownField } from "../own-fields.js";
import type { NamedPart, ToldRun } from "../society/member-watch.js";
import { partGoals } from "./delegate-parts.js";

const textAt = (value: unknown, key: string): string => {
  const text = value !== null && typeof value === "object" ? ownField(value, key) : undefined;
  return typeof text === "string" ? text.trim() : "";
};

const firstLine = (text: string): string => text.split("\n", 1)[0]!.trim();

/** One file with a name of its own; a folder, or several files, is not what a part is called by. */
function fileOf(part: unknown): string | undefined {
  for (const field of ["files", "scope"]) {
    const list = part !== null && typeof part === "object" ? ownField(part, field) : undefined;
    if (!Array.isArray(list) || list.length !== 1) continue;
    const [file] = list as readonly unknown[];
    if (typeof file === "string" && /^[^\s*]+\.[a-z0-9]+$/iu.test(file.trim())) return file.trim();
  }
  return undefined;
}

function partOf(part: unknown): NamedPart[] {
  const [id, name] = [textAt(part, "id"), firstLine(textAt(part, "goal"))];
  if (id === "" || name === "") return [];
  const file = fileOf(part);
  return [{ id, name, ...(file !== undefined ? { file } : {}) }];
}

/** `input` is the call as the team gets it: with the ids of its parts. */
export function partsTold(input: unknown): ToldRun {
  const children =
    input !== null && typeof input === "object" ? ownField(input, "children") : undefined;
  const names = (Array.isArray(children) ? children : []).flatMap(partOf);
  const job = firstLine(textAt(input, "name"));
  const task = textAt(input, "task");
  // Without a task of its own the call got one from its parts put together, and that is the name of none.
  const [first = ""] = partGoals(input);
  const isFromParts = first !== "" && /^(?:;|\n|$)/u.test(task.replace(firstLine(first), ""));
  return {
    ...(names.length > 0 ? { names } : {}),
    ...(job !== "" ? { job } : {}),
    ...(task !== "" && !isFromParts ? { about: firstLine(task) } : {}),
  };
}
