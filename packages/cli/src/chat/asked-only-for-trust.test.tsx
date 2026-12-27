/**
 * In a folder that is not trusted most commands are asked about, and the person has to hear why: the card says so where the same
 * command would run, or could be allowed for the chat, in a trusted folder. Everywhere else the sentence would be untrue.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { cleanup, render } from "ink-testing-library";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeChatApproveTool, renderConfirmGate } from "./approval-gate.js";
import {
  ASKED_FOR_LACK_OF_TRUST,
  ASKED_ONLY_FOR_LACK_OF_TRUST,
  whyWithoutTrust,
} from "./approval-decline-copy.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { askingAsLane } from "./lane-approval-origin.js";
import { ApprovalOverlay } from "./tui/components/ApprovalOverlay.js";
import { approvalCardRowBudget } from "./tui/components/approval-card-layout.js";
import { noAnswerBefore, promptTakesEnter } from "./tui/prompt-ready.test-helper.js";
import { defaultTuiTheme } from "./tui/theme.js";
import type { TuiApprovalDecision, TuiApprovalRequest } from "./tui/types.js";
import type { ChatConfirmRequest } from "./types.js";

// The setup of the suite pins a computer that holds commands; here the report of the sandbox counts.
vi.mock(
  "./shell-confinement-posture.js",
  async () => await vi.importActual("./shell-confinement-posture.js"),
);

let folder: string;
beforeAll(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-only-for-trust-")));
  mkdirSync(path.join(folder, "src"));
  writeFileSync(path.join(folder, "src/app.ts"), "export const a = 1;\n");
  writeFileSync(path.join(folder, "notes.txt"), "milk\n");
  writeFileSync(
    path.join(folder, "package.json"),
    JSON.stringify({
      name: "shop",
      scripts: { test: "vitest run", build: "tsc", deploy: "node work.js" },
    }),
  );
  writeFileSync(path.join(folder, "run.sh"), "#!/bin/sh\necho work\n", { mode: 0o755 });
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

interface Place {
  readonly trusted: boolean;
  readonly isHeld?: boolean;
  readonly refused?: boolean;
  readonly heldBack?: boolean;
  readonly answers?: boolean;
}

/** The cards that one call brings. Nobody says yes. */
async function cardsFor(request: ToolApprovalRequest, place: Place): Promise<ChatConfirmRequest[]> {
  const cards: ChatConfirmRequest[] = [];
  const sandbox = new LocalSandbox({ mode: "local", root: folder, inheritEnv: false });
  Object.defineProperty(sandbox, "describeConfinement", {
    configurable: true,
    writable: true,
    value: () => ({
      shell: {
        writeConfinement: "enforced",
        mountNamespace: {
          enforced: place.isHeld !== false,
          readOnlyPaths: [],
          hiddenPaths: [],
          skipped: [],
        },
      },
    }),
  });
  const trust = Object.assign(() => place.trusted, {
    refused: () => place.refused === true,
    heldBack: () => place.heldBack === true,
  });
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      confirm: async (card: ChatConfirmRequest) => {
        cards.push(card);
        return false;
      },
    },
    true,
    sandbox,
    false,
    () => [],
    undefined,
    place.answers !== false,
    () => "auto-edit",
    () => [],
    trust,
  );
  await approve(request);
  return cards;
}

const program = (command: string, ...args: string[]): ToolApprovalRequest =>
  asBuiltInCall({
    id: "a",
    toolName: "terminal_exec" as ToolApprovalRequest["toolName"],
    callId: "c",
    arguments: { command, args },
    reason: "asks",
  });
const line = (command: string): ToolApprovalRequest =>
  asBuiltInCall({
    id: "a",
    toolName: "shell" as ToolApprovalRequest["toolName"],
    callId: "c",
    arguments: { command },
    reason: "asks",
  });

const LINES = [
  "ls -la",
  "cat notes.txt",
  "git status",
  "git log --oneline -5",
  "git commit -m done",
  "git push",
  "npm test",
  "npm run build",
  "npm install left-pad",
  "node --version",
  "lsof -i :3000",
  "mkdir -p src/new",
  "touch src/b.ts",
  "cp notes.txt src/notes.txt",
  "rm notes.txt",
  "rm -rf src",
  "chmod 777 notes.txt",
  "curl https://example.com",
  "cat /etc/hosts",
  "sudo ls",
  "echo a > notes.txt",
  "docker ps",
  "python3 -c 'print(1)'",
  "npm run deploy",
  "./run.sh --deploy production",
] as const;

const offersChat = (card: ChatConfirmRequest): boolean =>
  card.grants === undefined || card.grants.includes("session");

describe("the sentence about trust stands on the card of a command", () => {
  const calls: readonly (readonly [string, () => ToolApprovalRequest])[] = [
    ...LINES.map((text) => [text, () => line(text)] as const),
    ...LINES.filter((text) => !/[>'|&]/u.test(text)).map((text) => {
      const [first, ...rest] = text.split(" ");
      return [`${text}, without a shell`, () => program(first!, ...rest)] as const;
    }),
  ];

  it("exactly where a trusted folder would not ask, or would offer a yes for the chat", async () => {
    const said: string[] = [];
    for (const [name, call] of calls) {
      const [here] = await cardsFor(call(), { trusted: false });
      const [there] = await cardsFor(call(), { trusted: true });
      if (here === undefined) continue; // it runs in both
      const runsThere = there === undefined;
      const offersMore = !runsThere && !offersChat(here) && offersChat(there);
      // A trusted folder asks about what goes out too, and offers a yes for exactly that line: trust is not the reason.
      expect(here.askedForLackOfTrust === true, name).toBe(
        !name.includes("deploy") && (runsThere || offersMore),
      );
      if (here.askedForLackOfTrust === true) {
        said.push(name);
        expect(whyWithoutTrust(here.factor), name).toBe(
          runsThere ? ASKED_ONLY_FOR_LACK_OF_TRUST : ASKED_FOR_LACK_OF_TRUST,
        );
      }
      expect(there?.askedForLackOfTrust, name).toBeUndefined();
    }
    expect(said).toContain("git status");
    expect(said).not.toContain("git push");
    expect(said).not.toContain("rm -rf src");
  }, 120_000);

  it.each([
    ["a helper at work", { trusted: false }, true],
    ["the person refused changes in this turn", { trusted: false, refused: true }, false],
    ["a trusted folder holds everything back", { trusted: false, heldBack: true }, false],
    ["nothing holds commands on this computer", { trusted: false, isHeld: false }, false],
    ["the chat keeps no answers", { trusted: false, answers: false }, false],
  ] as const)("not where trust would change nothing: %s", async (_why, place, isLane) => {
    const ask = async (): Promise<ChatConfirmRequest[]> =>
      await cardsFor(line("git status"), place);
    const [card] = isLane ? await askingAsLane((confirm) => confirm, ask) : await ask();
    expect(card).toBeDefined();
    expect(card!.askedForLackOfTrust).toBeUndefined();
  });

  it("the choices of the card stay as they are", async () => {
    for (const text of ["git status", "git log --oneline -5"]) {
      const [card] = await cardsFor(line(text), { trusted: false });
      const { askedForLackOfTrust, ...rest } = card!;
      expect(askedForLackOfTrust, text).toBe(true);
      expect(rest.factor, text).toBe("reduced_directory");
      expect(rest.risk, text).toBe("low");
    }
  });
});

describe("the sentence is drawn", () => {
  afterEach(cleanup);
  beforeEach(noAnswerBefore);
  const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const base = {
    id: "t",
    command: "ls -la",
    risk: "low",
    factor: "reduced_directory",
    kind: "command",
    fromLocalGate: true,
    allowedDecisions: ["deny", "once"],
    yes: { place: "shop" },
  } as const satisfies TuiApprovalRequest;

  const open = async (more: Partial<TuiApprovalRequest>, columns: number, rows: number) => {
    const answers: TuiApprovalDecision[] = [];
    const view = render(
      <ApprovalOverlay
        theme={defaultTuiTheme}
        request={{ ...base, ...more }}
        columns={columns}
        rows={rows}
        motion="off"
        draft={() => ""}
        onStrayInput={() => undefined}
        onDecide={(decision) => {
          answers.push(decision);
        }}
      />,
    );
    await promptTakesEnter();
    await wait(1_200);
    const frame = (): string => view.lastFrame() ?? "";
    return {
      answers,
      height: () => frame().split("\n").length,
      words: () =>
        frame()
          .replace(/[│▏▄▀]/gu, " ")
          .replace(/\s+/gu, " "),
      choices: () =>
        frame()
          .split("\n")
          .map((row) =>
            row
              .replace(/[│▏]/gu, " ")
              .replace(/^\s*You\s+(?=❯)/u, "")
              .trim(),
          )
          .filter((row) => /^(?:❯ )?(?:Yes|No|Show)\b/u.test(row)),
      press: async (key: string) => {
        view.stdin.write(key);
        await wait(1_000);
      },
    };
  };

  it.each([
    [80, 24],
    [60, 20],
    [44, 16],
  ])(
    "whole on the card in %i columns and %i rows, with the same choices and the same mark",
    async (columns, rows) => {
      for (const command of ["ls -la", `node scripts/a.mjs ${"--name value ".repeat(12)}`]) {
        const without = await open({ command }, columns, rows);
        const choices = without.choices();
        cleanup();
        noAnswerBefore();
        const card = await open({ command, askedForLackOfTrust: true }, columns, rows);
        expect(card.words(), command).toContain(ASKED_ONLY_FOR_LACK_OF_TRUST);
        expect(card.choices(), command).toEqual(choices);
        expect(card.height(), command).toBeLessThanOrEqual(approvalCardRowBudget(rows));
        await card.press("\r");
        expect(card.answers, command).toEqual(["deny"]);
        cleanup();
        noAnswerBefore();
      }
    },
    40_000,
  );

  it("in the chat without the full screen, in one row of its own", () => {
    const card: ChatConfirmRequest = {
      command: "ls -la",
      risk: "low",
      factor: "reduced_directory",
      tool: "shell",
      grants: [],
      askedForLackOfTrust: true,
    };
    expect(renderConfirmGate(card)).toContain(`| trust  : ${ASKED_ONLY_FOR_LACK_OF_TRUST}\n`);
    expect(renderConfirmGate({ ...card, factor: "high_risk" })).toContain(ASKED_FOR_LACK_OF_TRUST);
    const { askedForLackOfTrust: _said, ...usual } = card;
    expect(renderConfirmGate(usual)).not.toContain("trust  :");
  });
});
