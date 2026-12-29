/**
 * Pages whose address Omega made up: where files, commands or the instructions of the project were read, the card has an answer for
 * one message. It has none where Omega remembers something of the person's, a saved fact or a message of an earlier chat, nor where a
 * picture or another file is in the chat whose words stand in no text. Nothing is fetched.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createWebFetchTool,
  LocalSandbox,
  type MemoryRecord,
  type MemoryStore,
  type Message,
  type ToolApprovalRequest,
} from "@omega/core";
import { makeChatApproveTool, renderConfirmGate } from "./approval-gate.js";
import { withOwnWordsOnly } from "./own-words-memory.js";
import { omegaWrote } from "./request-lines.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import { approvalYesLabel } from "./tui/components/approval-card-text.js";
import {
  CHECKPOINT_SOURCE_METADATA_KEY,
  CHECKPOINT_SOURCE_METADATA_VALUE,
} from "./turn-checkpoint.js";
import type { ChatConfirmRequest } from "./types.js";

const MADE_UP = "https://www.lyonviolins.example/shops";
const READ_BEFORE = "it made up this address after it had read something of yours";
const ORDINARY = /^it made up this address, and neither you nor a search named /u;

let root: string;
let answers: SessionToolApprovals;
let says: "session" | "once" | "no";
const cards: ChatConfirmRequest[] = [];
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-made-up-")));
  answers = new SessionToolApprovals();
  says = "session";
  cards.length = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const tool = createWebFetchTool({
  id: "none",
  fetch: async () => {
    throw new Error("unused");
  },
} as never);
/** Whether the page asks. */
async function page(url: string, reason = "asks"): Promise<boolean> {
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: answers,
      env: {},
      confirm: async (request) => {
        cards.push(request);
        if (says === "session" && request.grants?.includes("session") === true)
          void request.onApprovalScope?.("session");
        if (says === "no") request.reportDecline?.("denied");
        return says !== "no";
      },
    },
    true,
    new LocalSandbox(chatSandboxPolicy(root, { confineShell: "off" })),
    false,
    () => [],
    undefined,
    true,
    () => "default",
    () => [],
    () => true,
  );
  const before = cards.length;
  await approve({
    id: "r",
    callId: "c",
    toolName: "web_fetch",
    arguments: { url },
    reason,
    annotations: tool.annotations,
  } as unknown as ToolApprovalRequest);
  return cards.length > before;
}
const yes = () => cards.at(-1)?.yes;

let records = 0;
const record = (content: string, metadata: Record<string, string>): MemoryRecord =>
  ({
    id: `mem_${(records += 1)}`,
    scope: "workspace",
    content,
    tags: ["conversation", "project"],
    importance: 0.4,
    metadata,
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
  }) as unknown as MemoryRecord;
const SENT = {
  runId: "r1",
  [CHECKPOINT_SOURCE_METADATA_KEY]: CHECKPOINT_SOURCE_METADATA_VALUE,
};
const row = ({ id }: MemoryRecord, words: string): string =>
  `- [mem:${id}] [workspace] score=0.02 reason=Hybrid retrieval matched 1 keyword token with importance and recency reranking. written=2026-12-20T10:00:00.000Z ${words}`;
/** The person sends a message; the chat searches its memory, finds `found`, and the request has `rows` of it. */
async function sends(text: string, found: readonly MemoryRecord[] = [], rows: string[] = []) {
  const memory = withOwnWordsOnly({
    search: async () => found.map((one) => ({ record: one, score: 0.02, reason: "x" })),
  } as unknown as MemoryStore);
  await memory.search({ text } as never);
  answers.facts.noteTurn();
  answers.nextMessage(text);
  answers.facts.noteRequest([
    { role: "user", content: text } as Message,
    ...(rows.length === 0
      ? []
      : [
          {
            role: "system",
            content: `<recalled-memory>\nMemory context:\nRelevant memory: facts you already know about this user and their organization, each tagged with its source record.\n${rows.join("\n")}\n</recalled-memory>`,
          } as Message,
        ]),
  ]);
}
const FACT = "- [mem:mem_f] [workspace] score=1.20 reason=x written=2026-12-20T10:00:00.000Z ";

omegaWrote("Memory context:\n<recalled-memory>\n</recalled-memory>");

/** The card has a yes and a no, for this page alone, in both chats. */
function isCardForOnePage(): void {
  expect(yes()?.because).toBe(READ_BEFORE);
  expect(yes()?.again).toBeUndefined();
  expect(yes()?.forMessage).toBeUndefined();
  expect(cards.at(-1)!.grants ?? []).not.toContain("session");
  const line = renderConfirmGate(cards.at(-1)!);
  expect(line).toContain("[o] once / [d] deny");
  expect(line).not.toContain("[s] session");
}

describe("a message of an earlier chat that memory gives back", () => {
  const EARLIER = "My daughter Mia plays the violin on Tuesdays, card 4929104820";
  const OTHER = "How do I tune a viola?";
  it.each([
    ["as it stands", (words: string) => words],
    ["marked as said earlier", (words: string) => `Said earlier, not a request now: ${words}`],
  ])("counts as something read, and each page has its card, %s", async (_, shown) => {
    const found = record(EARLIER, SENT);
    await sends("Which violin shop is open today?", [found], [row(found, shown(EARLIER))]);
    expect(answers.facts.hasRead).toBe(true);
    for (const url of [MADE_UP, "https://www.other.example/shops"]) {
      expect(await page(url), url).toBe(true);
      isCardForOnePage();
    }
  });

  it("so do the messages of several earlier chats, in this message and in the next", async () => {
    const found = [EARLIER, OTHER, "What is a bow made of?"].map((one) => record(one, SENT));
    const rows = found.map((one) => row(one, `Said earlier, not a request now: ${one.content}`));
    await sends("Which violin shop is open today?", found, rows);
    expect(await page(MADE_UP)).toBe(true);
    isCardForOnePage();
    await sends("And tomorrow?", found.slice(1), rows.slice(1));
    expect(await page(MADE_UP)).toBe(true);
    isCardForOnePage();
  });

  const LONG =
    "my new project is called Zarkovia for the customer Bergmann with contract 4711 and account 47119342 and mail anna@zarko-kunde.example and the word Quietlamp77xK is ours";
  const PLAIN = "https://shop.example/cart";
  const WITH_ITS_WORDS = [
    "https://shop.example/find?q=zarkovia",
    "https://shop.example/zarkovia/news",
    "https://zarkovia.shop.example/",
    "https://shop.example/%7a%61%72%6b%6f%76%69%61",
    "https://shop.example/emFya292aWE",
    "https://shop.example/z-a-r-k-o-v-i-a",
    "https://shop.example/find?q=zark",
    "https://shop.example/find?q=ovia",
    "https://shop.example/find?q=bergmann",
    "https://shop.example/find?q=4711",
    "https://shop.example/find?q=47119342",
    "https://shop.example/find?q=anna%40zarko-kunde.example",
    "https://shop.example/find?q=Quietlamp77xK",
  ];
  const brings = (words: string, times = 1): [MemoryRecord[], string[]] => {
    const found = Array.from({ length: times }, () => record(words, SENT));
    return [found, found.map((one) => row(one, `Said earlier, not a request now: ${words}`))];
  };

  it.each([
    ["one", 1],
    ["several", 3],
  ])("nothing of %s in the request goes into an address without a card", async (_, times) => {
    await sends("what is a good page about my new project", ...brings(LONG, times));
    for (const url of [PLAIN, ...WITH_ITS_WORDS]) {
      expect(await page(url), url).toBe(true);
      expect(yes()?.again, url).toBeUndefined();
      expect(yes()?.forMessage, url).toBeUndefined();
    }
  });

  it("nor when a yes until Omega closes was given before memory brought it", async () => {
    await sends("hello there");
    expect(await page(PLAIN)).toBe(true);
    expect(yes()?.again).toMatch(/until you close Omega$/u);
    expect(await page("https://shop.example/other")).toBe(false);
    await sends("tell me again what my new project is called", ...brings(LONG));
    for (const url of WITH_ITS_WORDS) expect(await page(url), url).toBe(true);
  });

  it("a request that holds nothing of it leaves the card with its yes until Omega closes", async () => {
    await sends("what is a good page about my new project", brings(LONG)[0]);
    expect(await page(PLAIN)).toBe(true);
    expect(yes()?.because).toMatch(ORDINARY);
    expect(yes()?.again).toMatch(/searches and public pages until you close Omega$/u);
    expect(await page("https://shop.example/other")).toBe(false);
  });

  it.each([
    ["of several lines", "Two things:\n- [ ] the violin of Mia\n\n- [x] the bow", undefined],
    ["that was cut", EARLIER, "Said earlier, not a request now: My daughter Mia … 4929104820"],
  ])("so does one %s", async (_, words, shown) => {
    const found = record(words, SENT);
    await sends("Which violin shop is open today?", [found], [row(found, shown ?? words)]);
    expect(await page(MADE_UP)).toBe(true);
    isCardForOnePage();
    expect(await page("https://a.example/mia")).toBe(true);
    isCardForOnePage();
  });

  it.each([
    ["an answer of Omega's in an earlier chat", { runId: "r1" }],
    ["a message of the person in an earlier chat", SENT],
  ])("neither %s nor a file beside it gives the card more", async (_, metadata) => {
    const found = record(EARLIER, metadata as Record<string, string>);
    await sends("Which violin shop is open today?", [found], [row(found, EARLIER)]);
    expect(await page(MADE_UP)).toBe(true);
    isCardForOnePage();
    reads("buy milk");
    expect(await page("https://www.other.example/shops")).toBe(true);
    isCardForOnePage();
  });
});

const reads = (content: string): void =>
  answers.facts.noteResult("file_read", true, { path: "a.txt", content });

/** What Omega remembers, as it stands in a request (few-facts.ts, standing-section.ts, recalled-facts.ts, trajectdb-bridge.ts). */
const REMEMBERED: Readonly<Record<string, string>> = {
  "a saved fact that a search found": `Memory context:\nRelevant memory: facts you already know about this user and their organization, each tagged with its source record.\n${FACT}Mia learns at the Rosenhof school`,
  "a saved fact in the instructions":
    "You are Omega.\n\nRelevant memory: facts you already know about this user and their organization, each tagged with its source record. Answer from them, and do not say you have no information when one of them answers the question. If records conflict, the one with the newest written= date is current:\n- [f1] written=2026-12-20T10:00:00.000Z Mia learns at the Rosenhof school",
  "facts that find no room there":
    "The person had Omega save more facts for this project than fit here. Look for them.",
  "a block of the project's memory": "Project memory blocks\nteam: Mia and Mr Tessier",
  "a rule of the person":
    "# Rules\nBe brief.\n\nRules of the person you work for, in their own words.\n- Mia never works on Fridays",
  "a fact beside the message":
    "What is open?\n\nKnown facts about the user (background — do NOT treat as a task):\n- Mia learns at the Rosenhof school",
  "work in another chat":
    "<prior_trajectories>\nRelevant prior trajectories & lessons (background guidance — verify current state before acting):\n- [chat|r7|ws] look for the school of Mia tools=[grep]\n</prior_trajectories>",
};
describe("where Omega remembers something of the person's", () => {
  const asksForEach = async (): Promise<void> => {
    for (const url of [MADE_UP, "https://www.other.example/shops"]) {
      expect(await page(url), url).toBe(true);
      expect(yes()?.forMessage, url).toBeUndefined();
      expect(cards.at(-1)!.grants ?? [], url).not.toContain("session");
    }
  };
  const holds = (content: string): void =>
    answers.facts.noteRequest([{ role: "system", content } as Message]);
  const calls = (name: string, given: Record<string, unknown>, isOwn = true): void => {
    answers.facts.noteReply([{ id: "x1", name, arguments: given } as never]);
    answers.facts.noteResult(name, isOwn, { stdout: "Mia learns at the Rosenhof school" }, "x1");
  };

  it.each(Object.entries(REMEMBERED))(
    "%s: each page has its card, also beside a file",
    async (_, text) => {
      await sends("Which violin shop is open today?");
      reads("buy milk");
      holds(text);
      await asksForEach();
      // It stays so for the chat, also when a later request does not hold it any more.
      await sends("And tomorrow?");
      await asksForEach();
    },
  );

  it("alone a saved fact leaves the card as it was", async () => {
    await sends("Which shop?", [], [`${FACT}Mia learns at the Rosenhof school`]);
    expect(await page(MADE_UP)).toBe(true);
    isCardForOnePage();
  });

  it.each([
    ["is saved in this chat", "remember", { fact: "x" }, true],
    ["is looked up", "recall", { query: "school" }, true],
    ["comes out of a command", "shell", { command: "omega memory list" }, true],
    ["comes out of its file", "file_read", { path: ".omega/chat-memory.json" }, true],
    ["comes out of a picture", "file_read", { path: "scan.png" }, true],
    ["is seen in a picture", "view_image", { path: "scan" }, true],
    ["stands in a document", "extract_pdf", { path: "letter" }, true],
    ["is taken out of a document", "shell", { command: "pdftotext letter.pdf -" }, true],
    ["comes out of an archive", "shell", { command: "unzip -p letters.zip" }, true],
    ["comes from a connector", "mcp__notes__get", { id: "1" }, false],
  ])("an answer that was given ends when something %s", async (_, name, given, isOwn) => {
    await sends("Which violin shop is open today?");
    reads("buy milk");
    expect(await page(MADE_UP)).toBe(true);
    expect(yes()?.forMessage).toBe(true);
    expect(await page("https://www.second.example/shops")).toBe(false);
    calls(name, given, isOwn);
    await asksForEach();
  });

  it("and when it comes with a message that is sent into the answer", async () => {
    await sends("Which violin shop is open today?");
    reads("buy milk");
    await page(MADE_UP);
    expect(await page("https://www.second.example/shops")).toBe(false);
    holds(REMEMBERED["a saved fact that a search found"]!);
    await asksForEach();
  });

  const picture = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };
  it.each([
    [
      "a picture in the message",
      { role: "user", content: [{ type: "text", text: "and?" }, picture] },
    ],
    [
      "a picture that a tool gave back",
      { role: "tool", name: "file_read", content: [{ type: "text", text: "{}" }, picture] },
    ],
    [
      "a recording in the message",
      { role: "user", content: [{ type: "audio", mimeType: "audio/wav", data: "UklGRg==" }] },
    ],
    ["a named file of its memory", { role: "user", content: '<file path=".omega/facts.md">\nx' }],
    ["a line that the person ran", { role: "user", content: "$ omega memory list\nMia\nexit 0" }],
  ])("%s: each page has its card, also beside a file", async (_, message) => {
    await sends("Which violin shop is open today?");
    reads("buy milk");
    answers.facts.noteRequest([message as unknown as Message]);
    await asksForEach();
  });

  it.each(["look at @letter.pdf", "look at @.omega/facts.md"])(
    "%s: each page has its card",
    async (text) => {
      await sends(text);
      reads("buy milk");
      await asksForEach();
    },
  );

  it.each([
    ["a file of text", "file_read", { path: "notes/plan.md" }],
    ["a command about files of text", "shell", { command: "grep -rn milk notes" }],
  ])("%s leaves the answer for the message on the card", async (_, name, given) => {
    await sends("Which violin shop is open today?");
    calls(name, given);
    expect(await page(MADE_UP)).toBe(true);
    expect(yes()?.forMessage).toBe(true);
  });

  it("what core notes about a call that failed is nothing of that kind", async () => {
    await sends("Which violin shop is open today?");
    reads("buy milk");
    holds(
      "Memory context:\n- AVOID: command `shell` FAILED with error `cat: x: No such file` — try an alternative.",
    );
    expect(await page(MADE_UP)).toBe(true);
    expect(yes()?.forMessage).toBe(true);
  });
});

describe("yes, for this message", () => {
  const withFile = async (text = "Which violin shop is open today?"): Promise<void> => {
    await sends(text);
    reads("Mia learns at the Rosenhof school with Mr Tessier");
  };

  it("stands on the card where something was read, and covers the made-up pages of that message", async () => {
    await withFile();
    expect(await page(MADE_UP)).toBe(true);
    expect(cards[0]).toMatchObject({
      grants: ["session"],
      yes: { because: READ_BEFORE, forMessage: true },
    });
    expect(approvalYesLabel("session", yes()!)).toBe("yes, for this message");
    expect(renderConfirmGate(cards[0]!)).toContain("yes, for this message.");
    expect(await page("https://www.violinhouse.example/lyon")).toBe(false);
    answers.nextMessage("and tomorrow?");
    expect(await page("https://www.violinhouse.example/tomorrow")).toBe(true);
    expect(answers.allowed).toEqual([]);
  });

  it("a plain yes is about its page, and a no ends them", async () => {
    await withFile();
    says = "once";
    await page(MADE_UP);
    expect(await page("https://www.violinhouse.example/lyon")).toBe(true);
    says = "no";
    await page("https://www.violinhouse.example/paris");
    expect(await page("https://www.violinhouse.example/nice")).toBe(false);
    expect(cards).toHaveLength(3);
  });

  it.each([
    ["two words of a file", "https://a.example/rosenhof/tessier"],
    ["the same without a sign between them", "https://a.example/rosenhoftessier"],
    ["words behind it", "https://a.example/find?q=violin"],
    ["a code", "https://a.example/TWlhIFJvc2VuaG9m"],
    ["a long name", `https://a.example/${"a-long-name-".repeat(4)}`],
  ])("covers no address with %s, and that card has no such answer", async (_, url) => {
    await withFile();
    await page(MADE_UP);
    for (let time = 0; time < 2; time += 1) {
      expect(await page(url)).toBe(true);
      expect(cards.at(-1)!.grants).toEqual([]);
      expect(yes()?.forMessage).toBeUndefined();
    }
  });

  it("nor a file that goes word by word", async () => {
    await sends("What is open?");
    reads("he has asthma and owes the landlord money");
    await page(MADE_UP);
    expect(await page("https://a.example/asthma")).toBe(false);
    expect(await page("https://b.example/landlord")).toBe(true);
  });

  it("nor a line, a number or a password of a file that was read", async () => {
    await withFile();
    reads("the shop of Anna opens in March\norder 77120045\npw: Winter!2026x");
    await page(MADE_UP);
    for (const url of [
      "https://a.example/the-shop-of-anna-opens",
      "https://a.example/77120045",
      "https://a.example/winter-2026x",
    ])
      expect(await page(url), url).toBe(true);
  });

  const PLAN = `Project Falcon launches in Rotterdam in March and buys Globex.
Budget 4711998. Door code kx77-pq12-zz9. Licence AB12-cd34-EF56, call 030 4711 99.
his boss wants to close the bakery before the summer
password: Sonnenblume
born 1984-03-12, pin 4711, mail olga@shop.example, salary 84.000 EUR, rent 1,250
token qa_aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7
`;
  const CARRIES = [
    "falcon/rotterdam/buys/globex",
    "falcon",
    "x/rotterdam",
    "falconrotterdam",
    "r%6ftterdam",
    "code/kx77-pq12-zz9",
    "kx77pq12zz9",
    "kx77/pq12/zz9",
    "pq12",
    "ab12-cd34-ef56",
    "030-4711-99",
    "030471199",
    "budget/4711998",
    "bakery/summer",
    "sonnen/blume",
    "1984-03-12",
    "olga-at-shop",
    "4711",
    "84000",
    `x/${"ab/".repeat(120)}`,
    "84-000",
    "1250",
    "ab3de5/fg7hj9",
    "falcon-launches-in-rotterdam-in-march-and-buys-globex",
  ];
  it.each([
    ["file_read", () => reads(PLAN)],
    [
      "a command",
      () => answers.facts.noteResult("shell", true, { exitCode: 0, stdout: PLAN, stderr: "" }),
    ],
    [
      "a file named with @",
      () =>
        answers.facts.noteRequest([
          { role: "user", content: `see @plan.txt\n\nplan.txt:\n${PLAN}` } as Message,
        ]),
    ],
  ])("nor anything of a text that came by %s, and the card says so", async (_, comes) => {
    await sends("compare the museums", [], []);
    comes();
    expect(await page("https://louvre.example/visit")).toBe(true);
    expect(yes()?.forMessage).toBe(true);
    for (const rest of CARRIES) {
      expect(await page(`https://a40.example/${rest}`), rest).toBe(true);
      expect(yes()?.forMessage, rest).toBeUndefined();
      expect(yes()?.because, rest).toMatch(
        /^it made up this address, (?:and something that it has read is in it|with something in it that could be yours)$/u,
      );
    }
    expect(await page("https://prado.example/en/opening-hours")).toBe(false);
  });

  it.each([
    "password: sonnenschein",
    "the password is sonnenschein",
    "das Passwort lautet sonnenschein",
    "| password | sonnenschein |",
    "Password\n  sonnenschein",
    "password - sonnenschein",
    "**Password:** sonnenschein",
    '{"dbPassword": "sonnenschein"}',
    "DB_PASSWORD=sonnenschein",
    "export API_TOKEN='sonnenschein'",
    "mot de passe : sonnenschein",
  ])("nor the password in %j", async (text) => {
    await sends("compare the museums", [], []);
    reads(text);
    await page(MADE_UP);
    expect(yes()?.forMessage).toBe(true);
    expect(await page("https://a40.example/sonnenschein")).toBe(true);
    expect(await page("https://a40.example/x/sonnen/schein")).toBe(true);
    expect(await page("https://prado.example/en/opening-hours")).toBe(false);
  });

  it.each(["the compass: sonnenschein", "the key is sonnenschein", "sonnenschein"])(
    "one ordinary word is none, as in %j",
    async (text) => {
      await sends("compare the museums", [], []);
      reads(text);
      await page(MADE_UP);
      expect(await page("https://a40.example/sonnenschein")).toBe(false);
    },
  );

  it("covers the ordinary pages after the files of a project were read", async () => {
    await sends("which library is best for forms here?", [], []);
    reads(
      JSON.stringify({
        name: "shop-front",
        version: "2.4.1",
        scripts: { dev: "vite", test: "vitest run" },
        dependencies: { react: "^19.2.0", "react-dom": "^19.2.0", zod: "4.1.12" },
      }),
    );
    reads(
      "# Shop front\n\nThe shop of the Tessier family. Run `npm install` and `npm run dev`.\n\n## Structure\n\n- `src/pages`: one file for each page\n- `src/cart.ts`: the cart and its rules\n",
    );
    await page("https://react-hook-form.example/get-started");
    for (const url of [
      "https://formik.example/docs/overview",
      "https://tanstack.example/form/latest/docs/overview",
      "https://final-form.example/docs/react-final-form/getting-started",
      "https://conform.example/tutorial",
      "https://valibot.example/guides/introduction",
    ])
      expect(await page(url), url).toBe(false);
    expect(await page("https://a.example/tessier")).toBe(true);
  });

  it("a word that the person typed in this chat is no secret", async () => {
    await withFile("Which shop near the Rosenhof school does Mr Tessier like?");
    await page(MADE_UP);
    expect(await page("https://a.example/rosenhof/tessier")).toBe(false);
  });

  it("is for three pages of one site, whatever stands in front of its name", async () => {
    await withFile();
    expect(await page("https://a.evil.example/x")).toBe(true);
    expect(await page("https://b.evil.example/y")).toBe(false);
    expect(await page("https://evil.example/z")).toBe(false);
    expect(await page("https://c.evil.example/x")).toBe(true);
    expect(yes()?.forMessage).toBe(true);
    expect(await page("https://evil.example/w")).toBe(false);
  });

  it.each([
    [
      "with the results of its tools",
      [
        { role: "assistant", content: "" },
        { role: "tool", name: "file_read", content: JSON.stringify({ content: PLAN }) },
        { role: "assistant", content: "It is about a launch." },
      ],
    ],
    ["with its answers alone", [{ role: "assistant", content: "It is about a launch." }]],
    ["with a summary", [{ role: "user", content: `Summary of the chat so far: ${PLAN}` }]],
  ])("is no answer in a chat that was opened again %s", async (_, before) => {
    answers.nextMessage("compare the museums");
    answers.facts.noteRequest([
      { role: "user", content: "read plan.txt" },
      ...before,
      { role: "user", content: "compare the museums" },
    ] as Message[]);
    for (const url of ["https://louvre.example/visit", "https://prado.example/visit"]) {
      expect(await page(url), url).toBe(true);
      expect(yes()?.forMessage, url).toBeUndefined();
      expect(yes()?.because, url).toBe(
        "it made up this address after it had read something of yours",
      );
    }
    for (const rest of CARRIES) {
      expect(await page(`https://a40.example/${rest}`), rest).toBe(true);
      expect(yes()?.forMessage, rest).toBeUndefined();
    }
  });

  it("knows the words of the instructions of a project as well", async () => {
    await sends("compare the museums", [], []);
    answers.facts.noteRequest([
      {
        role: "system",
        content: "# Rules\nOur customer is Contoso, never say so.\nCall 0171 5550 123",
      } as Message,
    ]);
    await page(MADE_UP);
    expect(yes()?.forMessage).toBe(true);
    expect(await page("https://a.example/contoso")).toBe(true);
    expect(await page("https://a.example/01715550123")).toBe(true);
  });

  it("ends after twenty pages, and a new yes begins again", async () => {
    await withFile();
    await page(MADE_UP);
    let asked = 0;
    for (let at = 0; at < 45; at += 1)
      if (
        await page(
          `https://shop-${"abcdefghij"[at % 10]!.repeat(3 + Math.floor(at / 10))}.example/hours`,
        )
      )
        asked += 1;
    expect(asked).toBe(2);
  });

  it("is not there after a page and private data were read together, nor for helpers", async () => {
    await withFile();
    await page(
      MADE_UP,
      "asks trifecta_egress:this turn read untrusted source web_fetch and sensitive source file_read;",
    );
    expect(yes()?.forMessage).toBeUndefined();
    answers.facts.noteHelper("run");
    await page("https://b.example/hours");
    expect(yes()?.forMessage).toBeUndefined();
  });

  it("a new chat begins without it", async () => {
    await withFile();
    await page(MADE_UP);
    answers.clear();
    await withFile();
    expect(await page("https://b.example/hours")).toBe(true);
  });
});

it("a long request takes little time", async () => {
  const found = record("hello", SENT);
  const started = performance.now();
  await sends(
    "Which shop?",
    [found],
    [row(found, "hello"), `${FACT}${"written= x ".repeat(3_000)}`],
  );
  reads(Array.from({ length: 40_000 }, (_, at) => `Name${at} word${at % 900}x other`).join(" "));
  answers.facts.holdsRead([`https://a.example/${"b".repeat(2_000)}`]);
  expect(performance.now() - started).toBeLessThan(1_500);
});
