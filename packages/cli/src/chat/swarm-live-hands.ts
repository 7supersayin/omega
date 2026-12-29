/**
 * The controls of the team board (tui/society-control.ts) for swarms that can grow: agents that joined run beside the engine, so its
 * controls do not know them. Words go the same way for every agent, so one that ends before it read them goes on once more.
 */
import type { SwarmLiveBus } from "./swarm-live-bus.js";
import type { TuiSocietyControl } from "./tui/society-control.js";

export function withSwarmsThatGrow(
  engine: TuiSocietyControl,
  bus: SwarmLiveBus,
): TuiSocietyControl {
  const held = (isHeld: boolean): void => {
    for (const swarm of bus.all()) swarm.isHeld = isHeld;
    if (!isHeld) bus.places.look();
  };
  return {
    ...engine,
    // An agent that joined has one task: paused, it goes on with that and begins no other one.
    pause: (taskId) => bus.ofTask(taskId)?.agent.isAdded === true || engine.pause(taskId),
    resume: (taskId) => bus.ofTask(taskId)?.agent.isAdded === true || engine.resume(taskId),
    stop: (taskId) => {
      const found = bus.ofTask(taskId);
      return found?.agent.isAdded === true ? found.swarm.stop(found.agent) : engine.stop(taskId);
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
