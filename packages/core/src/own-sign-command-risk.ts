import { ratesStartedNames } from "./confined-line.js";
import { regExpTest } from "./own-fields.js";
import type { OmegaCommandRiskAssessment } from "./worker-command-approval.js";
import {
  omegaShellCommandWordDetails,
  ShellReadBudget,
  withinOwnShellReadBudget,
} from "./worker-command-segments.js";

/** The variables by which Omega knows a command of a tool and a hook of the person. `$NAME` only reads one. */
const OWN_SIGN = /(?<!\$\{?)OMEGA_(?:TOOL_CALL|HOOK_(?:EVENT|WORD))/i;
const EMPTY_ENVIRONMENT = /^(?:-|-[0v]*i.*|--ignore-environment)$/;
/** Programs that take a name to look for it, to print it or to keep it as text. */
const KEEPS_TEXT = new Set(
  "ag awk cat diff echo egrep fgrep git grep head ls printenv printf rg sed tail wc".split(" "),
);

/**
 * The risk of a line, raised where the line names one of these variables other than as text, or starts Omega with an empty
 * environment: Omega would then not see that a tool started it. Nothing is raised where the command runs in a kernel sandbox,
 * which holds back the saved keys, or where nobody can be asked.
 */
export function withOwnSign(
  command: string,
  risk: OmegaCommandRiskAssessment,
): OmegaCommandRiskAssessment {
  if (!ratesStartedNames()) return risk;
  const plain = command.replace(/['"\\]/g, "");
  if (
    !regExpTest(OWN_SIGN, plain) &&
    !(regExpTest(/\benv\b/, plain) && regExpTest(/\bomega\b/i, plain))
  )
    return risk;
  const hides = withinOwnShellReadBudget(
    new ShellReadBudget(command.length),
    () => hidesToolCall(command),
    () => true,
  );
  if (!hides) return risk;
  return {
    level: risk.level === "critical" ? "critical" : "high",
    factors: ["hides_tool_call", ...risk.factors],
  };
}

function hidesToolCall(command: string): boolean {
  return omegaShellCommandWordDetails(command).commands.some(({ texts, literals, assignments }) => {
    const names = literals.map((word) => word?.slice(word.lastIndexOf("/") + 1));
    if (assignments.some((text) => regExpTest(OWN_SIGN, text))) return true;
    if (KEEPS_TEXT.has(names[0] ?? "")) return false;
    if (texts.some((text) => regExpTest(OWN_SIGN, text))) return true;
    return (
      names.includes("env") &&
      literals.some((word) => word !== undefined && regExpTest(EMPTY_ENVIRONMENT, word)) &&
      // Omega itself, or a word that is a line of its own: `bash -c 'omega chat'`.
      (names.some((name) => name !== undefined && regExpTest(/^omega(?:\.\w+)?$/i, name)) ||
        texts.some((text) => regExpTest(/\s/, text) && regExpTest(/\bomega\b/i, text)))
    );
  });
}
