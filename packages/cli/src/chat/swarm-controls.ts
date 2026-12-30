/**
 * The person's hands on the swarms that work now: to write to one agent, to stop only that one, to hold a swarm. Each swarm
 * has controls of its own, and a task id says to which one an agent belongs. Core gives the controls no right: they stop,
 * hold and pass on words of the person, and nothing else.
 */
import {
  createSocietyTreeControl,
  type JsonObject,
  type SocietyAddMembersOptions,
  type SocietyAddMembersResult,
  type SocietyTreeControl,
} from "@omega/core";
import type { TuiSocietyControl } from "./tui/society-control.js";

const FROM_THE_BOARD = "from Society Watch";

/** More agents for a swarm that works: parts in the short form of the call, with `files` for one that writes. */
export type JoinSwarm = (
  parts: readonly JsonObject[],
  options?: SocietyAddMembersOptions,
) => Promise<SocietyAddMembersResult>;

export class SwarmControls {
  private readonly live = new Set<SocietyTreeControl>();
  private readonly doors = new Map<SocietyTreeControl, JoinSwarm>();

  /** Lets more agents join the swarm that began last. All of them do, or none, with the reason. */
  readonly join: JoinSwarm = async (parts, options) => {
    const door = this.doors.get([...this.live].at(-1)!);
    return door === undefined ? { ok: false, reason: "no swarm is running" } : door(parts, options);
  };

  /** The controls of one swarm for as long as it works. */
  begin(): {
    readonly control: SocietyTreeControl;
    readonly over: () => void;
    readonly opens: (join: JoinSwarm) => void;
  } {
    const control = createSocietyTreeControl({ actor: "user" });
    this.live.add(control);
    return {
      control,
      over: () => {
        this.live.delete(control);
        this.doors.delete(control);
      },
      opens: (join) => void this.doors.set(control, join),
    };
  }

  /** What the screen takes. `route` is the control of a team that the message itself is routed to. */
  forScreen(route: () => SocietyTreeControl | undefined): TuiSocietyControl {
    const all = (): readonly SocietyTreeControl[] => {
      const own = route();
      return own === undefined ? [...this.live] : [own, ...this.live];
    };
    // A control does nothing and says no to a task that is not its own.
    const whose = (act: (control: SocietyTreeControl) => boolean): boolean => all().some(act);
    const every = (act: (control: SocietyTreeControl) => void): boolean => {
      const now = all();
      for (const control of now) act(control);
      return now.length > 0;
    };
    return {
      available: () => this.live.size > 0 || route() !== undefined,
      pause: (taskId) => whose((control) => control.pause(taskId, `paused ${FROM_THE_BOARD}`)),
      resume: (taskId) => whose((control) => control.resume(taskId, `resumed ${FROM_THE_BOARD}`)),
      stop: (taskId) => whose((control) => control.stop(taskId, `stopped ${FROM_THE_BOARD}`)),
      hold: () => every((control) => control.hold(`held ${FROM_THE_BOARD}`)),
      release: () => every((control) => control.release(`released ${FROM_THE_BOARD}`)),
      steer: async (taskId, note) => {
        for (const control of all()) {
          const outcome = await control.steer(taskId, note);
          if (outcome.status !== "not_running") return outcome;
        }
        return { status: "unavailable" };
      },
    };
  }
}
