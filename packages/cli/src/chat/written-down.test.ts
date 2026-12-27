/** What `/bug` and `/feedback` say: a plain question without words, and with words the page where the person can send them. */
import { expect, it } from "vitest";
import { createBugSlashCommand } from "./bug-surface.js";
import { handleFeedbackCommand, type ChatOperatorState } from "./operator-state.js";
import { writtenDown } from "./written-down.js";

const operator = (): ChatOperatorState => ({ feedbackItems: [] }) as unknown as ChatOperatorState;

function bug(line: string, forPerson = true): string {
  let out = "";
  const command = createBugSlashCommand<object>({
    io: { stdout: { write: (text: string) => ((out += text), true) } },
    json: false,
    sessionId: "chat-1",
    projectId: "shop",
    workspaceRoot: "/tmp/shop",
    getProviderId: () => "gateway",
    operator: operator(),
    getModel: () => "m",
    getTurns: () => 1,
    getHistoryMessages: () => 2,
    forPerson,
  });
  void command.run(line, {});
  return out;
}

it("asks in plain words when nothing stands behind the command", () => {
  expect(bug("/bug")).toBe(
    "\n  What went wrong? Type it behind the command, for example: /bug the list jumps when I scroll\n",
  );
  expect(handleFeedbackCommand("", operator(), false, true)).toContain("What do you think?");
});

it("says that nothing was sent, and gives the page with the person's own words as its title", () => {
  const link =
    "https://github.com/future-agi/omega/issues/new?template=bug_report.yml&title=the%20list%20jumps%20%26%20flickers";
  expect(bug("/bug the list jumps & flickers")).toBe(
    `\n  Written down. Nothing was sent.\n  To send it to us, open this page, look it over and send it:\n  ${link}\n`,
  );
  const state = operator();
  expect(handleFeedbackCommand("too long", state, false, true)).toContain(
    "template=feature_request.yml&title=too%20long",
  );
  expect(handleFeedbackCommand("", state, false, true)).toBe(
    "\n  Written down in this chat (1):\n    too long\n",
  );
});

it("keeps the link short and whole for long words, several rows and half a sign", () => {
  const link = writtenDown("bug_report.yml", `first\nsecond \ud83d ${"x".repeat(300)}`).at(-1)!;
  expect(link).toMatch(/title=first%20second%20/u);
  expect(decodeURIComponent(link).length).toBeLessThan(180);
});

it("a script reads the rows it always read", () => {
  expect(bug("/bug the list jumps", false)).toContain("    status       : recorded\n");
  expect(handleFeedbackCommand("too long", operator(), false)).toBe(
    "\n  feedback recorded: fb-1\n",
  );
});
