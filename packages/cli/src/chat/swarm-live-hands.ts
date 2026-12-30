/**
 * The controls of the team board (tui/society-control.ts) for swarms that can grow: agents that joined can run beside the engine, so
 * its controls do not know them. Words go the same way for every agent, so one that ends before it read them goes on once more.
 */
import type { SwarmLiveBus } from "./swarm-live-bus.js";
import type { TuiSocietyControl } from "./tui/society-control.js";

export function withSwarmsThatGrow(
  engine: TuiSocietyControl,
  bus: SwarmLiveBus,
): TuiSocietyControl {
  /** Whether an agent runs beside the team, where its controls do not reach. */
  const isBeside = (taskId: string): boolean => {
    const agent = bus.ofTask(taskId)?.agent;
    return agent?.isAdded === true && agent.isOfTeam !== true;
  };
  const held = (isHeld: boolean): void => {
    for (const swarm of bus.all()) swarm.isHeld = isHeld;
    if (!isHeld) bus.places.look();
  };
  return {
    ...engine,
    // An agent beside the team has one task: paused, it goes on with that and begins no other one.
    pause: (taskId) => isBeside(taskId) || engine.pause(taskId),
    resume: (taskId) => isBeside(taskId) || engine.resume(taskId),
    stop: (taskId) => {
      if (!isBeside(taskId)) return engine.stop(taskId);
      const { swarm, agent } = bus.ofTask(taskId)!;
      return swarm.stop(agent);
    },
    hold: () => {
      held(true);
      return engine.hold();
    },
    release: () => {
      held(false);
      return engine.release();
    },
    steer: async (taskId, note) => {
      const found = bus.ofTask(taskId);
      if (found === undefined) return engine.steer(taskId, note);
      const said = found.swarm.say({ text: note, from: "person", isOnBoard: true }, [found.agent]);
      const { read } = await said.heard;
      return { status: read > 0 ? "delivered" : "not_delivered" };
    },
  };
}
