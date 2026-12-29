import type { ChatSlashCommand } from "../chat-slash-registry.js";
import type { RealtimeSlashCommandInput } from "./realtime-surface.js";

/** `/realtime`. What it does is loaded when somebody sends it: a chat starts without it. */
export function createRealtimeSlashCommand<Ctx>(
  input: RealtimeSlashCommandInput,
): ChatSlashCommand<Ctx> {
  return {
    name: "/realtime",
    summary:
      "realtime receipt inspection; --server selects an endpoint, live network only with explicit --live or --probe",
    acceptsArgs: true,
    source: "builtin",
    run: async (line) => {
      const { runRealtimeCommand } = await import("./realtime-surface.js");
      await runRealtimeCommand(input, line);
    },
  };
}
