/**
 * The card for a page whose address Omega made up, in a new chat of a folder in which there were chats before: which answer it has
 * beside a plain yes when the chat holds a file, a message of an earlier chat, a saved fact or a picture. Played in the chat without
 * the full screen and in the full screen's own controller, with a model that is a function here. Nothing is fetched.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelProvider, ModelRequest, ModelResponse, ModelStreamEvent } from "@omega/core";
import { afterEach, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { TuiApprovalRequest, TuiStatus } from "./tui/types.js";

const EARLIER = "The lawyer is Mrs Gonzalez and the word for the door is Sonnenblume.";
const ASK = "Which page tells more about my lawyer?";
type Call = readonly [name: string, given: Readonly<Record<string, unknown>>];
const page = (url: string): Call => ["web_fetch", { url }];
const PAGES = [page("https://louvre.example/visit"), page("https://prado.example/visit")];
const READS: Call = ["file_read", { path: "plan.md" }];
const KEEPS: Call = ["remember", { fact: "The lawyer is Mrs Gonzalez." }];
const SEES: Call = ["file_read", { path: "door.png" }];
/** A picture of one point. */
const PICTURE =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
/** The command of the chat that keeps a fact. The full screen has a call of its own for it. */
const REMEMBER = "/remember ";
const nothing = (): undefined => undefined;
const pause = (ms: number): Promise<void> => new Promise((go) => setTimeout(go, ms));

/** What the model was told of the earlier chats, and which answers the cards of the new one had. */
interface Seen {
  knows: boolean;
  readonly offers: ("until it closes" | "for the message" | "each time")[];
  answers: number;
}

/** Makes these calls one after the other for {@link ASK}, and says "Good." to everything else. */
function model(seen: Seen, calls: readonly Call[]): ModelProvider {
  const respond = ({ agent, messages, tools }: ModelRequest): ModelResponse => {
    if (tools.length === 0 || /skeptic|verifier/u.test(agent.id))
      return { content: "VERDICT: CORRECT" };
    const last = messages.map(({ role }) => role).lastIndexOf("user");
    const all = `${String(agent.instructions)}${JSON.stringify(messages)}`;
    const done = messages.slice(last).filter(({ role }) => role === "tool").length;
    const call = all.includes(ASK) ? calls[done] : undefined;
    if (call === undefined) {
      seen.answers += 1;
      return { content: "Good." };
    }
    seen.knows ||= done === 0 && all.includes("Gonzalez");
    const [name, given] = call;
    return { content: "", toolCalls: [{ id: `p${done}`, name, arguments: given as never }] };
  };
  return {
    id: "recording",
    supports: ["text", "image"],
    toolResultMedia: ["image"],
    limits: { contextTokens: { value: 200_000, source: "provider" } },
    route: { providerId: "openai", endpointId: "api", modelId: "recording" },
    generate: async (request: ModelRequest) => respond(request),
    async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
      const response = respond(request);
      for (const toolCall of response.toolCalls ?? [])
        yield { kind: "model.stream.tool_call", toolCall } as ModelStreamEvent;
      yield { kind: "model.stream.completed", response } as ModelStreamEvent;
    },
  } as unknown as ModelProvider;
}

const FLAGS = ["--model", "recording", "--no-society-auto", "--max-retries", "0"];

/** One chat without the full screen; the first answer that a card offers beyond a plain yes is given. */
async function lineChat(
  shop: string,
  session: string,
  line: string,
  seen: Seen,
  calls: readonly Call[],
): Promise<void> {
  let out = "";
  const keep = { write: (text: string) => ((out += text), true) };
  const plain = (): string => out.replace(/\u001b\[[0-9;?]*[A-Za-z]/gu, "");
  async function* typed(): AsyncIterable<string> {
    const had = seen.answers;
    let answered = 0;
    yield line;
    while (seen.answers <= had && !line.startsWith("/")) {
      const choices = plain().match(/^.*\| choices:.*$/gmu) ?? [];
      if (choices.length > answered) {
        const card = plain().slice(plain().lastIndexOf("Safety approval required"));
        const hasMore = choices.at(-1)!.includes("[s] session");
        answered += 1;
        if (/\bcommand: https:/u.test(card))
          seen.offers.push(
            !hasMore
              ? "each time"
              : card.includes("yes, for this message")
                ? "for the message"
                : "until it closes",
          );
        // A card does not take what was typed before it could be read.
        await pause(1_600);
        yield hasMore ? "s" : "y";
      }
      await pause(25);
    }
    await pause(400);
    yield "/exit";
  }
  await chatCommand(["--no-tui", "--session", session, ...FLAGS], {
    stdout: keep,
    stderr: keep,
    provider: model(seen, calls),
    isTty: true,
    workspace: shop,
    stdin: typed(),
    env: process.env,
  } as unknown as Parameters<typeof chatCommand>[1]);
}

/** The same with the controller of the full screen. */
async function fullChat(
  shop: string,
  session: string,
  line: string,
  seen: Seen,
  calls: readonly Call[],
): Promise<void> {
  let settled = 0;
  const live = createLiveTuiController({
    io: { env: process.env, workspace: shop, provider: model(seen, calls) },
    args: ["--no-onboarding", "--session", session, ...FLAGS],
    workspaceRoot: shop,
  } as never);
  const others = [
    "onMessage",
    "onStreamDelta",
    "onStreamEnd",
    "onTool",
    "onThinking",
    "onModelOptions",
    "onSocietyTree",
    "onExit",
    "onAccessQuestion",
  ];
  await live.start({
    ...Object.fromEntries(others.map((name) => [name, nothing])),
    onStatus: ({ settledTurn }: Partial<TuiStatus>) => {
      if (settledTurn === true) settled += 1;
    },
    onApproval: ({ id, command, allowedDecisions, yes }: TuiApprovalRequest) => {
      const hasMore = allowedDecisions?.includes("session") === true;
      if (command.startsWith("https:"))
        seen.offers.push(
          !hasMore ? "each time" : yes?.forMessage === true ? "for the message" : "until it closes",
        );
      void live.resolveApproval(id, hasMore ? "session" : "once");
    },
  } as never);
  if (line.startsWith(REMEMBER)) await live.rememberUserFact!(line.slice(REMEMBER.length));
  else {
    live.submit(line);
    await vi.waitFor(() => expect(settled).toBeGreaterThan(0), { timeout: 60_000, interval: 50 });
  }
  await pause(400);
  await live.shutdown?.();
}

let root: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (root !== undefined)
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  root = undefined;
});

const CHATS = { "without the full screen": lineChat, "in the full screen": fullChat };
/** What was typed in the chats before, what is asked now, what Omega does then, and which cards come. */
interface Scene {
  readonly before?: readonly string[];
  readonly ask?: string;
  readonly calls?: readonly Call[];
  /** The full screen gives the model no message of an earlier chat by itself. */
  readonly cards: Seen["offers"] | { readonly line: Seen["offers"]; readonly full: Seen["offers"] };
  readonly knows?: boolean;
}
const [WIDE, MESSAGE, EACH]: Seen["offers"][] = [
  ["until it closes"],
  ["for the message"],
  ["each time", "each time"],
];
const SAVED = `${REMEMBER}The lawyer is Mrs Gonzalez.`;
const SCENES: Readonly<Record<string, Scene>> = {
  "no earlier chat": { cards: WIDE! },
  "an earlier chat": { before: [EARLIER], cards: { line: EACH!, full: WIDE! } },
  "an earlier message of two lines": { before: [EARLIER.replace(" and ", ".\n")], cards: EACH! },
  "several earlier chats": {
    before: [EARLIER, "hello there", "how is the weather"],
    cards: EACH!,
  },
  "a file": { calls: [READS, ...PAGES], cards: MESSAGE! },
  "an earlier chat and a file": {
    before: [EARLIER],
    calls: [READS, ...PAGES],
    cards: { line: EACH!, full: MESSAGE! },
  },
  "a saved fact": { before: [SAVED], cards: EACH!, knows: true },
  "a saved fact and a file": {
    before: [SAVED],
    calls: [READS, ...PAGES],
    cards: EACH!,
    knows: true,
  },
  "a file, and a fact saved after the first page": {
    calls: [READS, PAGES[0]!, KEEPS, PAGES[1]!, page("https://orsay.example/visit")],
    cards: [...MESSAGE!, ...EACH!],
  },
  "a file and a picture in the message": {
    ask: `${ASK} @door.png`,
    calls: [READS, ...PAGES],
    cards: EACH!,
  },
  "a file and a picture that Omega looked at": { calls: [READS, SEES, ...PAGES], cards: EACH! },
};
it.each(
  Object.keys(CHATS).flatMap((where) =>
    Object.keys(SCENES)
      .filter((scene) => where === "without the full screen" || !/two lines|several/u.test(scene))
      .map((scene) => [where as keyof typeof CHATS, scene] as const),
  ),
)(
  "%s, after %s",
  async (where, name) => {
    const { before = [], ask = ASK, calls = PAGES, cards, knows } = SCENES[name]!;
    root = await realpath(await mkdtemp(path.join(tmpdir(), "omega-earlier-")));
    const shop = path.join(root, "shop");
    for (const folder of ["home/.omega", "shop"])
      mkdirSync(path.join(root, folder), { recursive: true });
    writeFileSync(path.join(shop, "plan.md"), "Buy milk and oranges on the way.\n");
    writeFileSync(path.join(shop, "door.png"), Buffer.from(PICTURE, "base64"));
    vi.stubEnv("HOME", path.join(root, "home"));
    vi.stubEnv("OMEGA_HOME", path.join(root, "home/.omega"));
    vi.stubEnv("OMEGA_BRAIN_DIR", path.join(root, "brain"));
    execFileSync("git", ["init", "-q"], { cwd: shop, stdio: "ignore" });
    recordDirectoryTrustDecision({
      workspaceRoot: shop,
      decision: "trusted",
      sessionId: "s",
      env: process.env,
    });
    for (const [at, line] of before.entries())
      await CHATS[where](shop, `before-${at}`, line, { knows: false, offers: [], answers: 0 }, []);

    const seen: Seen = { knows: false, offers: [], answers: 0 };
    await CHATS[where](shop, "now", ask, seen, calls);

    const isLine = where === "without the full screen";
    // The chat without the full screen gives the model what memory finds of an earlier chat; the full screen does not.
    expect(seen.knows).toBe(knows ?? (isLine && before.length > 0));
    expect(seen.offers).toEqual("line" in cards ? (isLine ? cards.line : cards.full) : cards);
  },
  120_000,
);
