import { discoverSkillFiles } from "./chat/skill-files.js";
import { consentText } from "./consent-text.js";

/** The most skills named one by one in a note. */
const NAMED = 20;

/**
 * What `omega skill list` leaves out: the skills a chat in this folder also takes from the person's own folders and
 * from plugins, and the SKILL.md folders that it does not take, with the reason.
 */
export async function chatSkillNotes(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv,
): Promise<readonly string[]> {
  const { entries, skipped } = await discoverSkillFiles({
    workspaceRoot,
    env,
    projectAllowed: true,
  });
  const also = entries.filter((entry) => entry.scope !== "project");
  return [
    ...named(
      also.map(
        (entry) =>
          `a chat here also uses ${consentText(entry.name)}, from ${consentText(entry.source)}`,
      ),
    ),
    ...named(
      skipped.map(
        (skip) =>
          `a chat here does not use ${consentText(skip.source)}: ${consentText(skip.reason)}`,
      ),
    ),
  ];
}

const named = (lines: readonly string[]): readonly string[] =>
  lines.length <= NAMED
    ? lines
    : [...lines.slice(0, NAMED), `and ${lines.length - NAMED} more like the line above`];
