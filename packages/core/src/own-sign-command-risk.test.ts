import { describe, expect, it } from "vitest";
import { classifyOmegaCommandRisk, rateAskedLine } from "./index.js";
import { rateConfinedLine } from "./confined-line.js";

const asked = (command: string) => rateAskedLine(() => classifyOmegaCommandRisk(command));

describe("a line that changes how Omega knows a tool call", () => {
  it.each([
    "env -u OMEGA_TOOL_CALL omega chat",
    "env --unset=OMEGA_TOOL_CALL omega chat",
    "OMEGA_TOOL_CALL= omega chat",
    'OMEGA_HOOK_EVENT=Stop OMEGA_HOOK_WORD="$W" omega chat',
    "unset OMEGA_TOOL_CALL; omega chat",
    "export -n OMEGA_TOOL_CALL && omega chat",
    "bash -c 'unset OMEGA_TOOL_CALL; omega chat'",
    "echo $(env -u 'OMEGA_TOOL''_CALL' omega chat)",
    "python3 -c 'import os; os.environ.pop(\"OMEGA_TOOL_CALL\")'",
    "env -i PATH=/usr/bin omega chat",
    "env - HOME=/tmp node_modules/.bin/omega chat",
    "env -i bash -c 'omega chat'",
    "env -iuFOO omega chat",
    "env -iS 'omega chat'",
    "find . -exec env -i omega chat \\;",
    "$env:OMEGA_TOOL_CALL = ''; omega chat",
    "Remove-Item Env:OMEGA_TOOL_CALL; omega chat",
    "set OMEGA_TOOL_CALL=& omega chat",
  ])("%s: asked as what it is", (command) => {
    const { level, factors } = asked(command);
    expect([level, factors[0]]).toEqual(["high", "hides_tool_call"]);
  });

  it.each([
    "omega chat -p hi",
    "OPENAI_BASE_URL=http://localhost:8000/v1 omega chat -p hi",
    "env -i PATH=/usr/bin make",
    "env FOO=1 omega chat",
    "grep -rn OMEGA_TOOL_CALL packages",
    "rg OMEGA_HOOK_EVENT",
    "git grep OMEGA_TOOL_CALL",
    "echo $OMEGA_TOOL_CALL",
    "printenv OMEGA_TOOL_CALL",
    "grep env -i omega notes.txt",
  ])("%s: as before", (command) => {
    expect(asked(command).factors).not.toContain("hides_tool_call");
  });

  it("adds nothing where the command cannot read a saved key, or where nobody is asked", () => {
    const command = "env -u OMEGA_TOOL_CALL omega chat";
    const rate = () => classifyOmegaCommandRisk(command).factors;
    expect(rateAskedLine(() => rateConfinedLine(rate))).toEqual([]);
    expect(rate()).toEqual([]);
  });
});
