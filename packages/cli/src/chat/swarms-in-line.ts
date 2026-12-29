/**
 * Swarms that one answer asks for and that have not begun: they work one after the other, and a person sees the next one
 * before its turn comes. Watching only: nothing here starts a swarm, holds one back or changes its call.
 */
import type { ToolCall } from "@omega/core";
import { ownField } from "../own-fields.js";
import type { TeamWatch, TeamWatchEvent } from "../society/member-watch.js";
import { partGoals } from "./delegate-parts.js";

/** The tool whose calls are swarms. */
const STARTS_A_SWARM = "delegate_to_society";

/** The words of a call about the whole job; many a call names only its parts. */
function jobOf({ arguments: args }: ToolCall): string {
  const task = ownField(args, "task");
  if (typeof task === "string" && task.trim() !== "") return task.trim();
  return partGoals(args).join("; ");
}

export class SwarmsInLine {
  /** The calls that were told and whose turn has not come. */
  private readonly waiting = new Set<string>();

  constructor(private readonly watch: TeamWatch) {}

  /** The calls of one reply, before the first of them runs. The first swarm begins at once, so only those behind it wait. */
  planned(calls: readonly ToolCall[]): void {
    const swarms = calls.filter(({ name }) => name === STARTS_A_SWARM);
    for (const call of swarms.slice(1)) {
      const name = ownField(call.arguments, "name");
      this.waiting.add(call.id);
      this.tell({
        kind: "in-line",
        at: Date.now(),
        id: call.id,
        ...(typeof name === "string" && name.trim() !== "" ? { name: name.trim() } : {}),
        about: jobOf(call),
        tasks: partGoals(call.arguments).length,
      });
    }
  }

  /** The turn of this call has come (`begins`), or it came back and never began: the person or a rule said no. */
  over(id: string | undefined, begins: boolean): void {
    if (id !== undefined && this.waiting.delete(id))
      this.tell({ kind: "in-line-over", at: Date.now(), id, begins });
  }

  private tell(event: TeamWatchEvent): void {
    try {
      this.watch(event);
    } catch {
      /* the screen misses it, the swarm runs all the same */
    }
  }
}
