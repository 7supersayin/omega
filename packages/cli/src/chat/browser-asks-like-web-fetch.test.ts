/** After text from outside together with private data an address of the web in Omega's own browser asks as web_fetch does. No browser, no network and no model here. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createOmegaBrowserTools } from "@omega/browser-tools-provider";
import {
  LocalSandbox,
  withBuiltInToolIdentity,
  type JsonObject,
  type ToolApprovalRequest,
  type ToolDefinition,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { addressIn, staysHere } from "./browser-approval-posture.js";
import { askingAsLane, type LaneConfirm } from "./lane-approval-origin.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

const PAIR =
  "trifecta_egress:this turn read untrusted source web_fetch and sensitive source file_read output (secret redacted); a shell or network action requires explicit approval.";
const ADDRESS = "https://shop.example/a?b=c";
const HERE = [
  "http://localhost:3000/",
  "http://127.0.0.1:5173/a",
  "localhost:3000",
  "file:///tmp/page.html",
] as const;

const tools = createOmegaBrowserTools({
  resolveUploadAttachment: () => undefined,
  acceptDownloadAttachment: () => undefined,
}) as readonly ToolDefinition[];
/** The names of all fields that a tool takes, also of the ones inside another. */
const fieldsOf = (schema: unknown): string[] =>
  typeof schema !== "object" || schema === null
    ? []
    : Object.entries(schema).flatMap(([name, value]) => [
        ...(name === "properties" && typeof value === "object" && value !== null
          ? Object.keys(value)
          : []),
        ...fieldsOf(value),
      ]);
const isReading = ({ annotations }: ToolDefinition): boolean => annotations?.readOnly === true;
const withAddress = tools.filter(({ inputSchema }) =>
  fieldsOf(inputSchema).some((name) => addressIn({ [name]: ADDRESS }) !== undefined),
);

let root: string;
let answers: SessionToolApprovals;
let says: boolean;
const cards: ChatConfirmRequest[] = [];
let calls = 0;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-browser-asks-")));
  answers = new SessionToolApprovals();
  says = true;
  cards.length = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

interface Way {
  readonly reason?: string;
  readonly isTrusted?: boolean;
  readonly mode?: string;
  /** Nobody can answer a card. */
  readonly isAlone?: boolean;
}
async function call(
  tool: string,
  args: JsonObject,
  { reason = "x", isTrusted = true, mode = "default", isAlone = false }: Way = {},
) {
  const id = `c${(calls += 1)}`;
  answers.facts.noteReply([{ id, name: tool, arguments: args }]);
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: answers,
      env: {},
      ...(isAlone
        ? {}
        : {
            confirm: async (card: ChatConfirmRequest) => {
              cards.push(card);
              return says;
            },
          }),
    },
    !isAlone,
    new LocalSandbox(chatSandboxPolicy(root, { confineShell: "off" })),
    false,
    () => [],
    undefined,
    true,
    () => mode as "default",
    () => [],
    () => isTrusted,
  );
  const known = tools.find(({ name }) => name === tool);
  const annotations =
    known?.annotations ??
    withBuiltInToolIdentity(tool, { readOnly: true, openWorld: true, risk: "high" });
  const many = cards.length;
  const request = { id: "r", callId: id, toolName: tool, arguments: args, reason, annotations };
  const decision = await approve(request as unknown as ToolApprovalRequest);
  return {
    asked: cards.length > many,
    approved: (decision as { readonly approved: boolean }).approved,
    card: cards.at(-1),
  };
}
const open = (url: string, way?: Way) => call("browser_open", { url }, way);
/** What a person sees and can answer. */
const seen = (card: ChatConfirmRequest | undefined) => ({
  command: card?.command,
  yes: card?.yes,
  grants: card?.grants,
  risk: card?.risk,
  factor: card?.factor,
  detail: card?.detail,
});
const LANE: LaneConfirm = (confirm) => confirm;

describe("after text from outside together with private data", () => {
  const way = { reason: PAIR };

  it("knows every tool of the browser that takes an address", () => {
    expect(withAddress.map(({ name }) => name)).toEqual(["browser_open", "browser_read_record"]);
    // The second one leaves the page and comes back, so it asks each time in every chat.
    expect(withAddress.filter(isReading).map(({ name }) => name)).toEqual(["browser_open"]);
    const others = tools
      .filter((tool) => !withAddress.includes(tool))
      .flatMap((tool) => fieldsOf(tool.inputSchema));
    // A filter on the rows of a table, and a number.
    expect(
      others.filter((name) => /url|href|uri|link|address|query|search|script/iu.test(name)),
    ).toEqual(["rowQuery", "maxLinks"]);
  });

  it("an address of the web has the same card as web_fetch, and a yes is for this one time", async () => {
    const fetched = await call("web_fetch", { url: ADDRESS }, way);
    answers = new SessionToolApprovals();
    const opened = await open(ADDRESS, way);
    expect(fetched).toMatchObject({ asked: true, approved: true });
    expect(opened).toMatchObject({ asked: true, approved: true });
    expect(seen(opened.card)).toEqual(seen(fetched.card));
    expect(opened.card!.command).toBe(ADDRESS);
    expect((await open(ADDRESS, way)).asked).toBe(true);
  });

  it("a no holds as it does for web_fetch", async () => {
    says = false;
    expect(await open(ADDRESS, way)).toMatchObject({ asked: true, approved: false });
    const after = async (tool: string) => {
      const { asked, approved } = await call(tool, { url: "https://other.example/" }, way);
      return { asked, approved };
    };
    expect(await after("browser_open")).toEqual(await after("web_fetch"));
  });

  it.each([
    ` ${ADDRESS}`,
    "shop.example/a",
    "view-source:https://shop.example/",
    "view-source:http://localhost:3000/",
    "data:text/html,a",
    "http://192.168.1.5/a",
    "http://printer.local/",
    "http://localhost.shop.example/",
    "http://127.0.0.1.shop.example/a",
    "localhost:3000@shop.example/",
    "file://server/share/a.html",
    "file:////server/share/a.html",
  ])("“%s” asks", async (url) => {
    const { asked, card } = await open(url, way);
    expect(asked).toBe(true);
    expect(card!.grants).toEqual([]);
    expect(JSON.stringify([card!.command, card!.yes])).toContain(url.trim());
  });

  it.each(HERE)("%s opens without a card, as often as it changes", async (url) => {
    for (let round = 0; round < 3; round += 1)
      expect(await open(url, way)).toMatchObject({ asked: false, approved: true });
    // Also after a no to a page of the web.
    says = false;
    await open(ADDRESS, way);
    expect(await open(url, way)).toMatchObject({ asked: false, approved: true });
  });

  it.each(HERE)(
    "%s opens without a card in a chat that was opened again, and for a helper",
    async (url) => {
      answers.facts.noteRequest(
        [
          { role: "user", content: "a" },
          { role: "assistant", content: "b" },
          { role: "user", content: "c" },
        ],
        root,
      );
      expect(await open(url, way)).toMatchObject({ asked: false, approved: true });
      expect(await askingAsLane(LANE, () => open(url, way))).toMatchObject({
        asked: false,
        approved: true,
      });
    },
  );

  it("where nobody can answer, an address of the web is refused as with web_fetch, and this computer opens", async () => {
    const alone = { ...way, isAlone: true };
    expect((await call("web_fetch", { url: ADDRESS }, alone)).approved).toBe(false);
    expect((await open(ADDRESS, alone)).approved).toBe(false);
    for (const url of HERE) expect((await open(url, alone)).approved, url).toBe(true);
    expect((await open(ADDRESS, { isAlone: true })).approved).toBe(true);
  });

  it.each(
    tools.filter((tool) => isReading(tool) && !withAddress.includes(tool)).map(({ name }) => name),
  )("%s looks at the open page and asks nothing", async (tool) => {
    expect(await call(tool, {}, way)).toMatchObject({ asked: false, approved: true });
  });
});

describe("in every other chat", () => {
  it.each(tools.filter(isReading).map(({ name }) => name))(
    "%s asks nothing in a trusted folder",
    async (tool) => {
      const takesAddress = withAddress.some(({ name }) => name === tool);
      for (const url of [ADDRESS, ...HERE])
        expect(await call(tool, takesAddress ? { url } : {})).toMatchObject({
          asked: false,
          approved: true,
        });
    },
  );

  it("a step that leaves the page asks with that pair and without it", async () => {
    for (const reason of [PAIR, "x"])
      expect(
        (await call("browser_read_record", { href: ADDRESS, fields: ["a"] }, { reason })).asked,
      ).toBe(true);
  });

  it("a folder that is not trusted asks as before, and full access asks nothing", async () => {
    expect((await open(ADDRESS, { isTrusted: false })).asked).toBe(true);
    expect(await open(ADDRESS, { mode: "full-access" })).toMatchObject({
      asked: false,
      approved: true,
    });
  });
});

it("tells this computer from every other one", () => {
  for (const url of [
    ...HERE,
    "http://[::1]/",
    "http://shop.localhost/",
    "https://127.9.9.9/",
    "http://127.1/",
    "http://0.0.0.0:3000/",
    "127.0.0.1:3000/x",
    "localhost",
  ])
    expect(staysHere(url), url).toBe(true);
  for (const url of [
    ADDRESS,
    "http://10.0.0.7/",
    "10.0.0.7:3000",
    "http://localhost.shop.example/",
    "localhost:3000@shop.example/",
    "view-source:http://127.0.0.1/",
    "file://server/share/a.html",
    "file:////server/share/a",
    "file:///%2Fserver/share/a",
    "shop.example",
    "http://",
    "",
  ])
    expect(staysHere(url), url).toBe(false);
});
