/**
 * The interpreter host of an orchestration script, loaded when a script opens it: its engine, launchers and probes are a tenth of a
 * megabyte that no other chat needs. Every refusal is the host's own and comes from `open`, as when the host is there from the start.
 */
import type { OrchestrationInterpreterHost } from "./orchestration-script-host.js";

export function childProcessInterpreterHostLater(): OrchestrationInterpreterHost {
  return {
    kind: "child-process",
    open: async (input, options) =>
      (await import("./orchestration-script-host.js"))
        .createChildProcessInterpreterHost()
        .open(input, options),
  };
}
