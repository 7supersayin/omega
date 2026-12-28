/** A yes to a change of a file counts for what stood on the card: a file that changed meanwhile is asked about again, as it is now. */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type JsonObject, type ToolApprovalRequest } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatCommandIo, ChatConfirmRequest } from "./types.js";

const PAGE = "<h1>Hello</h1>\n<p>old</p>\n<footer>shop</footer>\n";
let shop: string;
let warned: string;
const at = (name: string): string => path.join(shop, name);
const save = (name: string, text: string) => () => writeFileSync(at(name), text);

beforeEach(() => {
  shop = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-change-on-card-")));
  save("greet.html", PAGE)();
  warned = "";
});
afterEach(() => rmSync(shop, { recursive: true, force: true }));

const write = (path_: string, content: string, more: JsonObject = {}): [string, JsonObject] => [
  "file_write",
  { path: path_, content, ...more },
];
const edit = (oldString: string, newString: string): [string, JsonObject] => [
  "edit_file",
  { path: "greet.html", oldString, newString },
];

/** One call at the gate. While the first card stands, `meanwhile[0]` happens, and so on; `answers` are what the person says, else yes. */
async function ask(
  [toolName, args]: [string, JsonObject],
  meanwhile: readonly (() => void)[] = [],
  {
    answers = [],
    io = {},
  }: { answers?: readonly ("no" | "chat")[]; io?: Partial<ChatCommandIo> } = {},
) {
  const cards: ChatConfirmRequest[] = [];
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      stderr: { write: (text: string) => ((warned += text), true) } as never,
      sessionToolApprovals: new SessionToolApprovals(),
      confirm: async (card) => {
        cards.push(card);
        meanwhile[cards.length - 1]?.();
        const answer = answers[cards.length - 1];
        if (answer === "chat") void card.onApprovalScope?.("session");
        if (answer === "no") card.reportDecline?.("denied");
        return answer !== "no";
      },
      ...io,
    },
    true,
    new LocalSandbox(chatSandboxPolicy(shop, { confineShell: "off" })),
    false,
    () => [],
    undefined,
    true,
    undefined,
    () => [],
    () => true,
  );
  const request = { id: "r", callId: "x", toolName, arguments: args, reason: "asks" };
  const decision = await approve(asBuiltInCall(request as unknown as ToolApprovalRequest));
  return { decision, cards };
}

describe("a file that changes while the question about it stands", () => {
  const waited = (what: string) =>
    `the file was ${what} while this question waited. Nothing is written yet: this is what a yes does now`;

  it("is asked about again with the person's newer text on the card", async () => {
    const mine = PAGE.replace("old", "my own words");
    const { decision, cards } = await ask(write("greet.html", "<h1>Hi</h1>\n"), [
      save("greet.html", mine),
    ]);
    expect(decision.approved).toBe(true);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ grants: ["session"] });
    expect(cards[0]!.yes?.always).toBeUndefined();
    expect(cards[0]!.detail).not.toContain("my own words");
    expect(cards[1]).toMatchObject({
      command: "write greet.html",
      edit: { originalContent: mine, proposedContent: "<h1>Hi</h1>\n" },
      // It covers this one time and opens on no: an Enter alone would lose what the person wrote.
      grants: [],
      yes: { always: waited("changed"), isAnew: true },
    });
    expect(cards[1]!.detail).toContain("-<p>my own words</p>");
    // The gate itself writes nothing.
    expect(readFileSync(at("greet.html"), "utf8")).toBe(mine);
  });

  it("is asked about again when another window made it, or somebody deleted it", async () => {
    const made = await ask(write("about.html", "a\nb\nc\n"), [save("about.html", "my line\n")]);
    expect(made.cards.map(({ detail }) => detail?.split("\n")[0])).toEqual([
      "@@ new file · 3 lines @@",
      expect.not.stringContaining("new file"),
    ]);
    expect(made.cards[1]!.detail).toContain("-my line");
    expect(made.cards[1]!.yes?.always).toBe(waited("made"));
    const gone = await ask(write("greet.html", "x\n"), [() => rmSync(at("greet.html"))]);
    expect(gone.cards[1]!.detail).toContain("@@ new file · 1 line @@");
    expect(gone.cards[1]!.yes?.always).toBe(waited("deleted"));
  });

  it("is not written after a no to the new card, and the model hears why", async () => {
    const { decision, cards } = await ask(
      write("greet.html", "x\n"),
      [save("greet.html", `${PAGE}mine\n`)],
      { answers: [undefined as never, "no"] },
    );
    expect(cards).toHaveLength(2);
    expect(decision).toMatchObject({ approved: false });
    expect(decision.reason).toMatch(
      /^Declined: .*greet\.html was changed by somebody else in the meantime: read it before you change it\.$/su,
    );
  });

  it("is not asked about again when the yes does what stood on the card", async () => {
    for (const [change, meanwhile] of [
      // Nothing happened, the same text was saved again, or somebody wrote just what Omega wants to write.
      [write("greet.html", "x\n"), () => undefined],
      [write("greet.html", "x\n"), save("greet.html", PAGE)],
      [write("greet.html", "x\n"), save("greet.html", "x\n")],
      // A change of a part leaves what the person changed elsewhere.
      [edit("old", "new"), save("greet.html", PAGE.replace("shop", "my shop"))],
      [write("greet.html", "end\n", { mode: "append" }), save("greet.html", `${PAGE}mine\n`)],
      [write("empty.txt", "x\n"), save("empty.txt", "")],
    ] as const) {
      save("greet.html", PAGE)();
      const { decision, cards } = await ask(change, [meanwhile]);
      expect([decision.approved, cards.length], JSON.stringify(change)).toEqual([true, 1]);
    }
  });

  it("is asked about again for an edit of the very line that the person changed", async () => {
    const mine = PAGE.replace("<p>old</p>", "<p class=mine>old</p>");
    const { cards } = await ask(edit("old", "new"), [save("greet.html", mine)]);
    expect(cards).toHaveLength(2);
    expect(cards[1]!.detail).toContain("-<p class=mine>old</p>");
    expect(cards[1]!.yes?.always).toBe(waited("changed"));
    // An edit that no longer fits is left to the tool, which changes nothing and says so.
    save("greet.html", PAGE)();
    expect((await ask(edit("old", "new"), [save("greet.html", "other\n")])).cards).toHaveLength(1);
  });

  it("is asked about once more after a yes for the whole chat", async () => {
    const { decision, cards } = await ask(
      write("greet.html", "x\n"),
      [save("greet.html", "mine\n")],
      { answers: ["chat"] },
    );
    expect([decision.approved, cards.length]).toEqual([true, 2]);
  });

  it("can be written although it never stands still", async () => {
    let count = 0;
    const log = () => writeFileSync(at("log.txt"), `row ${(count += 1)}\n`);
    log();
    const { decision, cards } = await ask(write("log.txt", ""), [log, log, log, log]);
    expect(decision.approved).toBe(true);
    expect(cards.map(({ yes }) => yes?.always)).toEqual([
      undefined,
      waited("changed"),
      "the file keeps changing. A yes writes over whatever it holds then; this is what it holds now",
    ]);
  });

  it("keeps the one answer of a program, and says on stderr what it wrote over", async () => {
    const { decision, cards } = await ask(
      write("greet.html", "x\n"),
      [save("greet.html", "mine\n")],
      { io: { nobodyAnswers: true } },
    );
    expect([decision.approved, cards.length]).toEqual([true, 1]);
    expect(warned).toBe(
      "omega: greet.html was changed while the question about it was open; the yes wrote over that version.\n",
    );
  });

  it("is asked about again in the line chat, under the same words", async () => {
    for (const [change, yes] of [
      [write("greet.html", "x\n"), "y"],
      [edit("old", "new"), "o"],
    ] as const) {
      save("greet.html", PAGE)();
      let text = "";
      const questions: string[] = [];
      const { decision } = await ask(change, [], {
        io: {
          confirm: undefined as never,
          color: false,
          stdout: { write: (chunk: string) => ((text += chunk), true) },
          readControlLine: async () => {
            questions.push(text);
            text = "";
            if (questions.length === 1) save("greet.html", PAGE.replace("<p>old", "<p>my old"))();
            return yes;
          },
        },
      });
      expect(decision.approved).toBe(true);
      expect(questions).toHaveLength(2);
      expect(questions[0]).not.toContain("while this question waited");
      expect(questions[1]).toContain(`${waited("changed").replace("the", "The")}.`);
      expect(questions[1]).not.toContain("Always asks");
      expect(questions[1]).toContain("<p>my old</p>");
    }
    expect(existsSync(at("greet.html"))).toBe(true);
  });
});
