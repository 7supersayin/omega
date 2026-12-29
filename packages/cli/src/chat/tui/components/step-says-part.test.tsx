import { describe, expect, it } from "vitest";
import {
  APPROVAL_HIDES_PART,
  beforePartHiddenNote,
  partHiddenFirst,
} from "../../terminal-text-sanitizer.js";
import { handleStreamRender } from "../../stream-records.js";
import type { ChatCommandIo } from "../../types.js";
import { commandWords } from "../command-words.js";
import { safeTuiHandlers } from "../error-safety.js";
import { stepAbout } from "../step-words.js";
import type { TuiTool } from "../types.js";
import { approvalWaitingBannerText } from "./ApprovalWaitingBanner.js";

// A made-up key, put together here so that no scanner takes it for a real one.
const KEY = ["ghp", "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7"].join("_");
const FRONT = "(part hidden) ";
const ADDRESS = `curl "https://a.test/v1?token=${KEY}&page=2"`;
const PLAIN = `TOKEN=${KEY} npm publish`;
const nothing = (): void => {};

/** A step as it reaches the screen. */
function onScreen(command: string): TuiTool {
  const seen: TuiTool[] = [];
  safeTuiHandlers({
    onMessage: nothing,
    onStreamDelta: nothing,
    onStreamEnd: nothing,
    onThinking: nothing,
    onStatus: nothing,
    onModelOptions: nothing,
    onExit: nothing,
    onApproval: nothing,
    onTool: (tool) => seen.push(tool),
  }).onTool({ id: "1", name: "shell", state: "running", detail: command, whole: command });
  return seen[0]!;
}

function inLineChat(command: string): string {
  let shown = "";
  const print = { write: (text: string): boolean => ((shown += text), true) };
  handleStreamRender(
    {
      kind: "model.stream.tool_call",
      toolCall: { id: "1", name: "shell", arguments: { command } },
    } as unknown as Parameters<typeof handleStreamRender>[0],
    { stdout: print, stderr: print } as unknown as ChatCommandIo,
    nothing,
  );
  return shown;
}

describe("the command of a step", () => {
  it("says it when more than a key is hidden, in front of a row that is cut at its end", () => {
    const step = onScreen(ADDRESS);
    expect(step.whole).not.toContain(KEY.slice(4));
    expect(beforePartHiddenNote(step.whole!)).toMatch(/^curl /u);
    expect(stepAbout(step).startsWith(`${FRONT}curl `)).toBe(true);
    expect(stepAbout({ ...step, whole: undefined } as unknown as TuiTool)).toBe(stepAbout(step));
    expect(partHiddenFirst(step.detail!).startsWith(FRONT)).toBe(true);
    // Nobody saw it begin, and the receipt has another text.
    const raw = JSON.stringify({ evidence: { commandLine: ["bash", "-lc", "curl [redacted]"] } });
    expect(stepAbout({ ...step, whole: undefined, raw } as unknown as TuiTool)).toBe(
      stepAbout(step),
    );
    // What Omega reads in the command does not change.
    expect(commandWords(step.whole!).effect).toBe(
      commandWords(beforePartHiddenNote(step.whole!)!).effect,
    );
    const short = commandWords(onScreen(`TOKEN=${KEY}; $TOKEN x`).whole!).name;
    expect(short.startsWith(FRONT)).toBe(true);
    expect(
      approvalWaitingBannerText(
        { id: "1", command: "npm test", risk: "low", hidesPart: true } as never,
        1,
        160,
      ),
    ).toContain(FRONT);
  });

  it("says nothing for an ordinary command", () => {
    for (const command of [PLAIN, "npm test", "git status # all of it"]) {
      const step = onScreen(command);
      expect(stepAbout(step)).not.toContain(FRONT);
      expect(inLineChat(command)).not.toContain(APPROVAL_HIDES_PART);
    }
    expect(stepAbout(onScreen("npm test"))).toBe("npm test");
  });

  it("says it in the chat without the full screen under the line that names the step", () => {
    const shown = inLineChat(`TOKEN=${KEY}; $TOKEN x`);
    expect(shown).not.toContain(KEY.slice(4));
    expect(shown).toMatch(
      /run · high ── \$ TOKEN=[^\n]*\n {2}│ A part of this line is hidden here\.\n/u,
    );
  });
});
