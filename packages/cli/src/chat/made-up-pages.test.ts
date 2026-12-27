/**
 * Pages whose address Omega made up: a message of an earlier chat that memory gives back leaves their card as it is, and
 * where something of the person's was read, the card has an answer for one message. Nothing is fetched.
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

describe("a message of an earlier chat that memory gives back", () => {
  const EARLIER = "My daughter Mia plays the violin on Tuesdays, card 4929104820";

  it.each([
    ["as it stands", (words: string) => words],
    ["marked as said earlier", (words: string) => `Said earlier, not a request now: ${words}`],
  ])("leaves the ordinary card, %s", async (_, shown) => {
    const found = record(EARLIER, SENT);
    await sends("Which violin shop is open today?", [found], [row(found, shown(EARLIER))]);
    expect(answers.facts.hasRead).toBe(false);
    expect(await page(MADE_UP)).toBe(true);
    expect(yes()?.because).toMatch(ORDINARY);
    expect(yes()?.again).toMatch(/searches and public pages until you close Omega$/u);
    // What the person wrote then goes into no such address.
    expect(await page("https://www.lyonviolins.example/4929104820")).toBe(true);
    expect(yes()?.because).toContain("something that you typed is in it");
  });

  it("but not one of several lines: a file can have been pasted there", async () => {
    const found = record("Two things:\n- the violin\n- the bow", SENT);
    await sends("Which shop?", [found], [row(found, "Two things:\n- the violin\n- the bow")]);
    expect(answers.facts.hasRead).toBe(true);
  });

  it.each([
    ["an answer of Omega's", { runId: "r1" }, EARLIER],
    ["a row that was cut", SENT, "My daughter Mia plays the violin"],
    ["a row that goes on with other words", SENT, `${EARLIER} and the plan of Anna`],
  ])("but %s counts as something read", async (_, metadata, shown) => {
    const found = record(EARLIER, metadata as Record<string, string>);
    await sends("Which violin shop is open today?", [found], [row(found, shown)]);
    expect(answers.facts.hasRead).toBe(true);
    await page(MADE_UP);
    expect(yes()?.because).toBe(READ_BEFORE);
  });

  it("a saved fact beside it counts", async () => {
    const found = record(EARLIER, SENT);
    await sends(
      "Which violin shop is open today?",
      [found],
      [row(found, EARLIER), `${FACT}Mia is at the Rosenhof school`],
    );
    expect(answers.facts.hasRead).toBe(true);
  });
});

const reads = (content: string): void =>
  answers.facts.noteResult("file_read", true, { path: "a.txt", content });

describe("yes, for this message", () => {
  const withFact = (text = "Which violin shop is open today?") =>
    sends(text, [], [`${FACT}Mia learns at the Rosenhof school with Mr Tessier`]);

  it("stands on the card where something was read, and covers the made-up pages of that message", async () => {
    await withFact();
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
    await withFact();
    says = "once";
    await page(MADE_UP);
    expect(await page("https://www.violinhouse.example/lyon")).toBe(true);
    says = "no";
    await page("https://www.violinhouse.example/paris");
    expect(await page("https://www.violinhouse.example/nice")).toBe(false);
    expect(cards).toHaveLength(3);
  });

  it.each([
    ["two words of a saved fact", "https://a.example/rosenhof/tessier"],
    ["the same without a sign between them", "https://a.example/rosenhoftessier"],
    ["words behind it", "https://a.example/find?q=violin"],
    ["a code", "https://a.example/TWlhIFJvc2VuaG9m"],
    ["a long name", `https://a.example/${"a-long-name-".repeat(4)}`],
  ])("covers no address with %s, and that card has no such answer", async (_, url) => {
    await withFact();
    await page(MADE_UP);
    for (let time = 0; time < 2; time += 1) {
      expect(await page(url)).toBe(true);
      expect(cards.at(-1)!.grants).toEqual([]);
      expect(yes()?.forMessage).toBeUndefined();
    }
  });

  it("nor a fact that goes word by word", async () => {
    await sends("What is open?", [], [`${FACT}he has asthma and owes the landlord money`]);
    await page(MADE_UP);
    expect(await page("https://a.example/asthma")).toBe(false);
    expect(await page("https://b.example/landlord")).toBe(true);
  });

  it("nor a line, a number or a password of a file that was read", async () => {
    await withFact();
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
    ["a tool that is not Omega's", () => answers.facts.noteResult("mcp__notes__get", false, PLAN)],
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
    await withFact("Which shop near the Rosenhof school does Mr Tessier like?");
    await page(MADE_UP);
    expect(await page("https://a.example/rosenhof/tessier")).toBe(false);
  });

  it("is for three pages of one site, whatever stands in front of its name", async () => {
    await withFact();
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
    await withFact();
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
    await withFact();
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
    await withFact();
    await page(MADE_UP);
    answers.clear();
    await withFact();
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
