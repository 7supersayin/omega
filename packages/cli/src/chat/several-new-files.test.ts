/** New files of one answer are one question, and its yes is for exactly these. The files are real ones; the tools do not run here, the test writes for them. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  LocalSandbox,
  type JsonObject,
  type ToolApprovalRequest,
  type ToolCall,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { cardFactsMiddleware } from "./card-facts.js";
import { undoKeeps } from "./edit-history-recorder.js";
import type { PermissionProfile } from "./permission-profiles.js";
import { holdPlaces } from "./rule-places.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatCommandIo, ChatConfirmRequest } from "./types.js";

// Tested here whether this release has it switched on or not (held-kinds.ts).
vi.mock("./held-kinds.js", async (original) => {
  const { HELD } = await original<typeof import("./held-kinds.js")>();
  return { HELD: { ...HELD, newFiles: true } };
});
// Each question here has been read before it is answered.
vi.mock("./tui/typing-pause.js", async (original) => ({
  ...(await original<typeof import("./tui/typing-pause.js")>()),
  msSince: () => 1_000,
}));

let base: string;
let shop: string;
let answers: SessionToolApprovals;
const cards: ChatConfirmRequest[] = [];
const state = { trusted: true, mode: "default" as "default" | "auto-edit" | "plan" };
let profile: PermissionProfile | undefined;
const at = (name: string): string => path.join(shop, name);
const save = (name: string, text = "x"): void => {
  mkdirSync(path.dirname(at(name)), { recursive: true });
  writeFileSync(at(name), text);
};

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-new-files-")));
  shop = path.join(base, "shop");
  mkdirSync(shop);
  save("readme.txt");
  answers = new SessionToolApprovals();
  answers.nextMessage("make me a tiny website for my cafe");
  cards.length = 0;
  Object.assign(state, { trusted: true, mode: "default" });
  profile = undefined;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  holdPlaces([], shop);
  rmSync(base, { recursive: true, force: true });
});

type Reply = readonly ToolCall[];
const write = (
  id: string,
  file: string,
  content = `text of ${file}\n`,
  more: JsonObject = {},
): ToolCall => ({
  id,
  name: "file_write",
  arguments: { path: file, content, ...more },
});
const SITE: Reply = [
  write("1", "index.html", "<h1>Cafe</h1>\n<p>Hello</p>\n"),
  write("2", "hours.html", "<h1>Hours</h1>\n"),
  write("3", "style.css", "h1 { color: red; }\n"),
];

/** What the person does on each card: the plain yes, the no, or the yes for all edits. `elsewhere`: a yes from a place that shows one file. */
type Answer = "yes" | "no" | "session" | "elsewhere" | "nobody";
function gate(answer: Answer = "yes", io: Partial<ChatCommandIo> = {}) {
  const trust = Object.assign(() => state.trusted, { refused: () => false });
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: answers,
      getPermissionProfile: () => profile,
      confirm: async (request) => {
        cards.push(request);
        if (answer === "nobody") request.reportDecline?.("interrupted");
        if (answer === "session") void request.onApprovalScope?.("session");
        if (answer === "no") request.reportDecline?.("denied");
        if (answer !== "elsewhere" && answer !== "nobody")
          request.onAnswerForAll?.(answer !== "no");
        return answer !== "no" && answer !== "nobody";
      },
      ...io,
    } as ChatCommandIo,
    true,
    new LocalSandbox(chatSandboxPolicy(shop, { confineShell: "off" })),
    false,
    () => [],
    (file, isChange) => undoKeeps(shop, file, isChange),
    true,
    () => state.mode,
    () => [],
    trust,
  );
  return async ({ id, name, arguments: args }: ToolCall) => {
    const before = cards.length;
    const request = {
      id: "r",
      callId: id,
      toolName: name,
      arguments: args,
      reason: "asks",
      annotations: {},
    };
    const decision = await approve(asBuiltInCall(request as unknown as ToolApprovalRequest));
    return {
      asked: cards.length > before,
      approved: decision.approved,
      reason: decision.reason ?? "",
    };
  };
}
/** The calls of an answer in their turn; what was allowed is written. `between`: something that happens before the turn of a call. */
async function play(
  reply: Reply,
  answer: Answer = "yes",
  between: (id: string) => void = () => undefined,
  io?: Partial<ChatCommandIo>,
) {
  answers.facts.noteReply(reply);
  const ask = gate(answer, io);
  const said: string[] = [];
  for (const call of reply) {
    between(call.id);
    const { asked, approved } = await ask(call);
    said.push(`${asked ? "asked" : "not asked"}, ${approved ? "yes" : "no"}`);
    if (approved && call.name === "file_write")
      save(String(call.arguments["path"]), String(call.arguments["content"]));
  }
  return said;
}
const names = (card = cards[0]): readonly string[] | undefined =>
  card?.yes?.files?.map(({ name }) => name);
const ONE_YES = ["asked, yes", "not asked, yes", "not asked, yes"];
const EACH = ["asked, yes", "asked, yes", "asked, yes"];

describe("new files of one answer", () => {
  it("are one question, with the text of each under its name, and one yes writes them all", async () => {
    expect(await play(SITE)).toEqual(ONE_YES);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      command: "write 3 new files",
      kind: "file_edit",
      grants: ["session"],
      workspaceContained: true,
      yes: {
        title: "write 3 new files",
        once: "yes, all 3",
        place: "shop",
        brief: "all edits in shop",
        marksYes: true,
        files: [
          { name: "index.html", lines: 2 },
          { name: "hours.html", lines: 1 },
          { name: "style.css", lines: 1 },
        ],
      },
    });
    expect(cards[0]!.detail?.split("\n")).toEqual([
      "@@ new file index.html · 2 lines @@",
      "+<h1>Cafe</h1>",
      "+<p>Hello</p>",
      "@@ new file hours.html · 1 line @@",
      "+<h1>Hours</h1>",
      "@@ new file style.css · 1 line @@",
      "+h1 { color: red; }",
    ]);
    // An editor can answer for one file only, so it is not asked about several.
    expect(cards[0]!.edit).toBeUndefined();
  });

  it("two of them say both", async () => {
    await play(SITE.slice(0, 2));
    expect(cards[0]!.yes?.once).toBe("yes, both");
  });

  it("a yes is for one time: the same call again asks", async () => {
    await play(SITE);
    rmSync(at("hours.html"));
    answers.facts.noteReply([SITE[1]!]);
    expect(await gate()(SITE[1]!)).toMatchObject({ asked: true });
  });

  it("the yes for all edits covers them, and the next file too", async () => {
    expect(await play(SITE, "session")).toEqual(ONE_YES);
    expect(await play([write("9", "menu.html")])).toEqual(["not asked, yes"]);
  });

  it("a no writes none of them, and nobody is asked again, also when a call is another one by then", async () => {
    const changed = SITE.map((call) => ({ ...call, arguments: { ...call.arguments } }));
    answers.facts.noteReply(SITE);
    const ask = gate("no");
    expect(await ask(SITE[0]!)).toMatchObject({ asked: true, approved: false });
    changed[2]!.arguments["content"] = "something else";
    for (const call of changed.slice(1)) {
      const { asked, approved, reason } = await ask(call);
      expect([asked, approved]).toEqual([false, false]);
      expect(reason).toContain(String(call.arguments["path"]));
      expect(reason).toMatch(/^Declined: /u);
    }
    // A new try may ask once more, as after the no to one file.
    answers.facts.noteReply([write("4", "hours.html")]);
    expect(await ask(write("4", "hours.html"))).toMatchObject({ asked: true });
  });

  it("an answer from a place that showed one file is for that file, and a card that ended without one says nothing of the others", async () => {
    expect(await play(SITE, "elsewhere")).toEqual(EACH);
    rmSync(at("index.html"));
    rmSync(at("hours.html"));
    rmSync(at("style.css"));
    expect(await play(SITE, "nobody")).toEqual(["asked, no", "asked, no", "asked, no"]);
  });
});

describe("a yes to several does not count", () => {
  it.each<[string, () => void]>([
    ["when somebody else has made the file meanwhile", () => save("hours.html", "mine")],
    [
      "when a link that leads nowhere lies there",
      () => symlinkSync(at("nowhere"), at("hours.html")),
    ],
    ["when the folder is trusted no longer", () => void (state.trusted = false)],
    ["after the next message", () => answers.nextMessage("go on")],
    ["after /approve clear", () => answers.clear()],
  ])("%s", async (_when, happens) => {
    const said = await play(SITE, "yes", (id) => (id === "2" ? happens() : undefined));
    expect(said.slice(0, 2)).toEqual(["asked, yes", "asked, yes"]);
  });

  it("for a call with other arguments, or behind a way that leads somewhere else now", async () => {
    const reply = [write("1", "a/one.txt"), write("2", "b/two.txt"), write("3", "c/three.txt")];
    answers.facts.noteReply(reply);
    const ask = gate();
    await ask(reply[0]!);
    expect(
      await ask({
        ...reply[1]!,
        arguments: { ...reply[1]!.arguments, content: "changed by a hook" },
      }),
    ).toMatchObject({ asked: true });
    mkdirSync(at("d"));
    symlinkSync(at("d"), at("c"));
    expect(await ask(reply[2]!)).toMatchObject({ asked: true });
  });

  it("at another level", async () => {
    answers.facts.noteReply(SITE);
    const ask = gate();
    await ask(SITE[0]!);
    state.mode = "plan";
    expect(await ask(SITE[1]!)).toMatchObject({ asked: false, approved: false });
  });
});

describe("a file has a question of its own", () => {
  const alone: readonly (readonly [string, () => ToolCall])[] = [
    ["when it exists", () => write("2", "readme.txt")],
    [
      "when a link that leads nowhere has its name",
      () => (symlinkSync(at("nowhere"), at("link.txt")), write("2", "link.txt")),
    ],
    ["outside the folder", () => write("2", "../other.txt")],
    ["when its path begins with the home folder", () => write("2", "~/notes.txt")],
    ["in a hidden folder", () => write("2", ".github/workflows/x.yml")],
    ["with a hidden name", () => write("2", "docs/.htaccess")],
    ["in node_modules", () => write("2", "node_modules/a/index.js")],
    ["when it tells Omega what to do", () => write("2", "AGENTS.md")],
    ["when programs load it by themselves", () => write("2", "package.json", "{}\n")],
    ["when it is a script by its name", () => write("2", "tools/run.sh")],
    ["with a character that nobody sees", () => write("2", "a.txt", "a\u202eb\n")],
    ["with such a character in its path", () => write("2", "a\u202eb.txt")],
    [
      "with a secret in it",
      () =>
        write("2", "a.txt", `key = "${["sk-proj-", "Ab3dEf6hIj9kLm2nOp5q".repeat(2)].join("")}"\n`),
    ],
    ["when it is not written whole", () => write("2", "a.txt", "a", { mode: "append" })],
    ["when it is no text", () => write("2", "a.png", "aGVsbG8=", { encoding: "base64" })],
    ["with the path of another one", () => write("2", "./index.html")],
    ["with the same path in another spelling", () => write("2", "INDEX.html")],
    ["below a file of the card", () => write("2", "index.html/a.txt")],
  ];
  it.each(alone)("%s, and it ends the group", async (_why, second) => {
    const reply = [
      write("1", "index.html"),
      second(),
      write("3", "third.txt"),
      write("4", "fourth.txt"),
    ];
    answers.facts.noteReply(reply);
    const ask = gate();
    expect(await ask(reply[0]!)).toMatchObject({ asked: true, approved: true });
    expect(cards[0]!.yes?.files).toBeUndefined();
    expect(cards[0]!.command).toBe("write index.html");
    // The two behind it are a question again.
    await ask(reply[2]!);
    expect(names(cards.at(-1))).toEqual(["third.txt", "fourth.txt"]);
  });

  it("when any other call stands between them, also one that only reads", async () => {
    const reply = [
      SITE[0]!,
      { id: "r", name: "file_read", arguments: { path: "readme.txt" } },
      SITE[1]!,
    ];
    answers.facts.noteReply(reply);
    await gate()(SITE[0]!);
    expect(names()).toBeUndefined();
  });

  it("when two calls have one id", async () => {
    answers.facts.noteReply([SITE[0]!, { ...SITE[1]!, id: "1" }]);
    await gate()(SITE[0]!);
    expect(names()).toBeUndefined();
  });

  it("when a rule asks about its path: one of the person, of a profile, or of the company", async () => {
    holdPlaces([{ words: "never change prod without asking", places: ["prod"] }], shop);
    const reply = [write("1", "a.txt"), write("2", "prod/b.txt")];
    answers.facts.noteReply(reply);
    await gate()(reply[0]!);
    expect(names()).toBeUndefined();
    holdPlaces([], shop);
    await gate()(reply[0]!);
    expect(names(cards.at(-1))).toEqual(["a.txt", "prod/b.txt"]);
    profile = {
      name: "careful",
      tools: { ask: ["file_write:prod/*"] },
    } as unknown as PermissionProfile;
    await gate()(reply[0]!);
    expect(names(cards.at(-1))).toBeUndefined();
  });
});

describe("whose text can have led to them", () => {
  it("a search in memory that found nothing brings none, and one that found something does", async () => {
    const middleware = cardFactsMiddleware(
      () => answers.facts,
      () => true,
      undefined,
      undefined,
      undefined,
      shop,
    );
    const call: ToolCall = { id: "r", name: "recall", arguments: { query: "cafe name, address" } };
    const brings = (content: JsonObject): unknown =>
      middleware.afterTool!({ id: "r", name: "recall", ok: true, content }, { call } as never);
    await brings({ ok: true, found: 0, memories: [] });
    expect(answers.facts.hasOutside).toBe(false);
    expect(await play(SITE)).toEqual(ONE_YES);
    for (const name of ["index.html", "hours.html", "style.css"]) rmSync(at(name));
    await brings({ ok: true, found: 1, memories: [{ content: "The cafe is called Linde." }] });
    expect(await play(SITE)).toEqual(EACH);
  });

  it("none of them is on a card with others once somebody else's text stands in the chat", async () => {
    answers.facts.noteOutside();
    expect(await play(SITE)).toEqual(EACH);
  });

  it("in a folder that is not trusted each has its own question: the texts there can be a stranger's", async () => {
    state.trusted = false;
    expect(await play(SITE)).toEqual(EACH);
  });
});

describe("where the mark may stand on the yes", () => {
  const many = (count: number): Reply =>
    Array.from({ length: count }, (_, nth) => write(`${nth}`, `page-${nth + 1}.html`));

  it("for six files, and not for seven", async () => {
    await play(many(6));
    expect(cards[0]!.yes).toMatchObject({ once: "yes, all 6", marksYes: true });
    rmSync(shop, { recursive: true });
    mkdirSync(shop);
    cards.length = 0;
    await play(many(7));
    expect(cards).toHaveLength(1);
    expect(cards[0]!.yes?.once).toBe("yes, all 7");
    expect(cards[0]!.yes?.marksYes).toBeUndefined();
  });

  it("not with a program to start among them", async () => {
    await play([SITE[0]!, write("2", "tool", "#!/usr/bin/env python3\nprint(1)\n")]);
    expect(names()).toEqual(["index.html", "tool"]);
    expect(cards[0]!.yes?.marksYes).toBeUndefined();
  });

  it("twelve files are one question, and the next ones the next", async () => {
    await play(many(14));
    expect(cards.map(({ yes }) => yes?.files?.length)).toEqual([12, 2]);
  });
});

it("in a window that has no room for the names each file is asked about alone", async () => {
  const rows = Object.getOwnPropertyDescriptor(process.stdout, "rows");
  try {
    Object.defineProperty(process.stdout, "rows", { value: 15, configurable: true });
    expect(await play(SITE)).toEqual(EACH);
  } finally {
    if (rows === undefined) delete (process.stdout as { rows?: number }).rows;
    else Object.defineProperty(process.stdout, "rows", rows);
  }
});

describe("in the chat without the full screen", () => {
  function line(...typed: string[]) {
    let text = "";
    const questions: string[] = [];
    const io: Partial<ChatCommandIo> = {
      confirm: undefined as never,
      color: false,
      stdout: {
        write: (chunk: string) => ((text += chunk), true),
      } as unknown as NodeJS.WritableStream,
      readControlLine: async () => {
        questions.push(text);
        text = "";
        return typed.shift();
      },
    };
    return { io, questions };
  }

  it("each file is printed as before, and one question stands below the last", async () => {
    const { io, questions } = line("y");
    expect(await play(SITE, "yes", undefined, io)).toEqual([
      "not asked, yes",
      "not asked, yes",
      "not asked, yes",
    ]);
    expect(questions).toHaveLength(1);
    const [printed] = questions;
    for (const words of [
      "index.html (new file)",
      "+ <h1>Cafe</h1>",
      "file 1 of 3",
      "hours.html (new file)",
      "file 2 of 3",
      "style.css (new file)",
      "+ h1 { color: red; }",
    ])
      expect(printed).toContain(words);
    expect(printed).toContain(
      "write these 3 files? [y]es · [N]o · [s] yes, and all edits in shop in this chat\n",
    );
    expect(printed!.match(/\[y\]es/gu)).toHaveLength(1);
  });

  it("a no is one for all of them", async () => {
    const { io, questions } = line("n");
    expect(await play(SITE, "yes", undefined, io)).toEqual([
      "not asked, no",
      "not asked, no",
      "not asked, no",
    ]);
    expect(questions).toHaveLength(1);
  });

  it("a yes to files that were not printed whole prints them, and asks again", async () => {
    const { io, questions } = line("y", "y");
    const long = Array.from({ length: 300 }, (_, nth) => `line ${nth + 1}`).join("\n");
    expect(await play([SITE[0]!, write("2", "long.txt", long)], "yes", undefined, io)).toEqual([
      "not asked, yes",
      "not asked, yes",
    ]);
    expect(questions).toHaveLength(2);
    expect(questions[0]).toContain(
      "write these 2 files? They have 302 lines: [v] shows all of them and asks again",
    );
    expect(questions[0]).not.toContain("line 200");
    expect(questions[1]).toContain("line 300");
  });
});
