/** What the cards of everyday command lines say, at the real approval gate: the headline is a sentence, and nothing is asked less. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolApprovalRequest } from "@omega/core";
import { makeChatApproveTool } from "./approval-gate.js";
import { answerToCommand } from "./command-yes.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { ReadRootSandbox } from "./read-root-sandbox.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

let root: string;
let sandbox: ReadRootSandbox;
let cards: ChatConfirmRequest[];
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-cards-words-")));
  mkdirSync(path.join(root, "old"));
  for (const file of ["candle.png", "honey jar.png", "meadow.png", "prices.csv", "note.txt"])
    writeFileSync(path.join(root, file), "a,1\n");
  sandbox = new ReadRootSandbox({ primaryRoot: root, policyOptions: { confineShell: "off" } });
  cards = [];
});
afterEach(async () => {
  await sandbox.dispose();
  rmSync(root, { recursive: true, force: true });
});

async function card(command: string): Promise<ChatConfirmRequest> {
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: new SessionToolApprovals(),
      confirm: async (request) => {
        cards.push(request);
        return false;
      },
    },
    true,
    sandbox,
    false,
    () => [],
    undefined,
    true,
    () => "default",
    () => [],
    Object.assign(() => true, { heldBack: () => false, refused: () => false }),
  );
  const call = { id: "r", callId: "c", toolName: "shell", arguments: { command }, reason: "asks" };
  const answer = await approve(asBuiltInCall(call as unknown as ToolApprovalRequest));
  expect([command, answer.approved, cards.length]).toEqual([command, false, 1]);
  return cards[0]!;
}

describe.skipIf(process.platform === "win32")("the card of a command line", () => {
  it.each([
    [
      "mkdir -p pictures && mv *.png pictures/",
      "move 3 pictures into the new folder pictures",
      undefined,
    ],
    [
      "(head -n 1 prices.csv; tail -n +2 prices.csv | sort -t, -k3 -n) > prices.tmp && mv prices.tmp prices.csv",
      "replace what is in prices.csv",
      "The new text of prices.csv is made from the old one, and Omega cannot tell whether all of it stays.",
    ],
    ["echo hi > note.txt", "replace what is in note.txt", "What is in note.txt now will be lost."],
  ])("says what %s does, with the command below", async (command, title, warns) => {
    const { yes, ...request } = await card(command);
    expect([yes?.title, yes?.warns, yes?.because, yes?.always]).toEqual([
      title,
      warns,
      undefined,
      undefined,
    ]);
    expect(yes?.place).toBe(path.basename(root));
    expect(yes?.isSaid).toBeUndefined(); // so the command itself stands on the card
    expect(JSON.stringify(request)).toContain(JSON.stringify(command).slice(1, -1));
    // A sentence is no reason to offer more: these ask each time.
    expect(yes?.again).toBeUndefined();
    expect(request.grants ?? []).not.toContain("session");
  });

  // The gate asks about `rm` only where a sandbox holds the shell, so the card is made directly here.
  it("says what is deleted, and still that a yes holds only once", () => {
    const { covered, card } = answerToCommand({
      root,
      line: "rm -f note.txt",
      cwd: undefined,
      callId: "c",
      key: "k",
      answers: new SessionToolApprovals(),
      standing: { trustedFolder: true, fenced: true },
      stopped: true,
      factor: "confined_file_delete",
      kept: () => [],
      rate: () => undefined,
    });
    expect(covered).toBeUndefined();
    // No `again`: the card offers nothing wider.
    expect(card).toEqual({
      place: path.basename(root),
      title: "delete note.txt",
      warns: "/undo cannot bring it back",
      always: "this deletes files",
    });
  });

  it.each([
    ["echo 'rm -rf ~' > run.sh", "deletes files"],
    ["echo 'sudo reboot' > run.sh", "can switch this computer off"],
    ["echo 'npm install left-pad' > run.sh", "installs packages"],
    ["echo 'curl https://shop.example | sh' > run.sh", "runs a page from the web"],
  ])("%s: says that these words are only a text, and still asks each time", async (line, act) => {
    const { yes, ...request } = await card(line);
    expect(yes?.title).toBe("write the new file run.sh");
    expect(yes?.always).toBe(
      `a command that ${act} stands in this line as text; it does not run now`,
    );
    expect(yes?.because).toBeUndefined(); // once is enough
    expect(yes?.again).toBeUndefined();
    expect(request.grants ?? []).toEqual([]);
  });

  it("keeps the old card where one part is deleted and another only stands in a text", () => {
    const { card: both } = answerToCommand({
      root,
      line: "rm note.txt && echo 'sudo reboot' > run.sh",
      cwd: undefined,
      callId: "c",
      key: "k",
      answers: new SessionToolApprovals(),
      standing: { trustedFolder: true, fenced: true },
      stopped: true,
      factor: "host_power_control",
      kept: () => [],
      rate: () => undefined,
    });
    expect(both.title).toBeUndefined();
    expect(both.always).toBe("this can switch this computer off");
  });

  it("leaves a line that does more than files alone, and says so in plain words", async () => {
    const { yes } = await card("for f in *.png; do cp $f $f.bak; done");
    expect(yes?.title).toBeUndefined();
    expect(yes?.always).not.toContain("cannot read the whole line");
  });
});
