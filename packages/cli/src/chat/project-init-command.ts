import { slashToken, type ChatSlashCommand } from "../chat-slash-registry.js";
import type { ProjectInitSlashCommandInput } from "./project-init-surface.js";

/** `/init`. What it does is loaded when somebody sends it: a chat starts without it. */
export function createProjectInitSlashCommand<Ctx>(
  input: ProjectInitSlashCommandInput,
): ChatSlashCommand<Ctx> {
  return {
    name: "/init",
    summary: "scan the project, seed project memory, and offer a reviewed AGENTS.md",
    acceptsArgs: true,
    source: "builtin",
    match: (line) => slashToken(line) === "/init",
    run: async (line) => {
      const { runProjectInitCommand } = await import("./project-init-surface.js");
      await runProjectInitCommand(input, line);
    },
  };
}
