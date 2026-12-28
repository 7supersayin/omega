/** What reads a whole message, command or output needs no longer than its length: a pasted text or a long page does not stop the chat. */
import type { ModelRequest } from "@omega/core";
import { expect, it } from "vitest";
import { isConversationalTurn } from "../society/engagement-gate.js";
import { renderUnknownSlashCommand } from "./command-palette.js";
import { chatToolSurfaceLoad } from "./deferred-tools-provider.js";
import { hasTrailingLineContinuation, stripTrailingLineContinuation } from "./input-buffer.js";
import { explicitOrganismRequestKind } from "./organism-workflow-choice/explicit-request.js";
import { looksReplacing, mayReplace } from "./replacing-push.js";
import {
  implementationActionClauseCount,
  implementationBehaviorClauseCount,
} from "./tui/implementation-request-scope.js";
import { testInvocation } from "./tui/red-green-invocation.js";
import { linesOf } from "./tui/step-words.js";
import { toolCardBody } from "./tui/tool-card-body.js";
import { roomFor } from "./turn-work.js";
import { restOfMessage } from "./typed-keys.js";
import { explicitTaskTreeContinuationRequested } from "./workflow-explicit-continuation.js";

const LONG = 100_000;
/** Made up when the test runs. */
const KEY = `ghp_${"aB3dE5gH7jK9".repeat(3)}`;
/** Pieces of which a long text is made, and words that the readers below look for. */
const PIECES = [
  ...[
    " ",
    "\t",
    "\n",
    "\r\n",
    "\\",
    "a",
    "A",
    "0",
    "é",
    "…",
    "-",
    "_",
    ".",
    "!",
    "?",
    ",",
    ";",
    ":",
    "/",
    "$",
    "{",
    "'",
    '"',
  ],
  ...[
    "a ",
    "-a",
    "a.",
    ". ",
    "\\\n",
    "\n>",
    "$(",
    "//",
    "http://a/",
    "push ",
    "push\n",
    "use subagents ",
    "the use ",
    "tests ",
  ],
  ...[
    "don't use the task tree ",
    "in the background ",
    "how to use the team ",
    "follow ",
    "call drive_task_tree ",
    "can't",
    "x's ",
  ],
];
const READERS: Readonly<Record<string, (text: string) => unknown>> = {
  "a talk or work": isConversationalTurn,
  "an unknown command": (text) => renderUnknownSlashCommand(`/${text}`),
  "tools to load": (text) =>
    chatToolSurfaceLoad(
      {
        agent: { id: "chat", name: "Chat", model: "m", instructions: "" },
        messages: [{ role: "user", content: text }],
        tools: [{ name: "video_transcript", description: "", inputSchema: { type: "object" } }],
      } as unknown as ModelRequest,
      { deferred: new Set(["video_transcript"]) } as never,
    ),
  "a line that goes on": (text) => [
    hasTrailingLineContinuation(text),
    stripTrailingLineContinuation(text),
  ],
  "a wish for helpers": explicitOrganismRequestKind,
  "a push": (text) => [mayReplace(text), looksReplacing(text)],
  "what is to be built": (text) => [
    implementationActionClauseCount(`fix it, ${text}`),
    implementationBehaviorClauseCount(`fix it, ${text}`),
  ],
  "a test run": (text) =>
    testInvocation({ name: "shell", detail: `npm test ${text}`, content: {} } as never),
  "the lines of an output": linesOf,
  "an output on its card": (text) => toolCardBody(JSON.stringify({ stdout: text, exitCode: 0 })),
  "whether to go on": (text) => roomFor(text, false),
  "whether a tree goes on": explicitTaskTreeContinuationRequested,
  "what is left beside a key": (text) => [restOfMessage(KEY + text), restOfMessage(text + KEY)],
};

it.each(Object.entries(READERS))(
  "reads very long texts at once: %s",
  (_, read) => {
    const slow = PIECES.flatMap((piece) =>
      ["", "x"].flatMap((end) => {
        const text = piece.repeat(Math.ceil(LONG / piece.length)) + end;
        const from = performance.now();
        read(text);
        const took = performance.now() - from;
        return took > 1_000 ? [`${JSON.stringify(piece)}: ${Math.round(took)} ms`] : [];
      }),
    );
    expect(slow).toEqual([]);
  },
  60_000,
);

it("a word at the far end of a long clause still says that no helpers are meant", () => {
  const far = "one more word ".repeat(400);
  for (const text of [
    `use background workers ${far} with a queue`,
    `the thread pool ${far} should use background workers`,
  ])
    expect(explicitOrganismRequestKind(text)).toBeUndefined();
  expect(explicitOrganismRequestKind(`use background workers ${far}`)).toBe("task_tree");
});

it("a push is found where one expression over the whole line finds it", () => {
  const parts = [
    ...["push", "Push", "git ", " ", "\n", "\r", "-f", "-", "--force", "--force-with-lease"],
    ...["+", ":", "$", "a", "main", "-d", "x"],
  ];
  let seed = 5;
  const next = (most: number): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % most;
  };
  let found = 0;
  for (let count = 0; count < 20_000; count += 1) {
    const line = Array.from({ length: 1 + next(12) }, () => parts[next(parts.length)]).join("");
    const may = /push[\s\S]*[-+:$]|\$[\s\S]*push/iu.test(line);
    const looks = /\bpush\s(?:[^\n]*\s)?(?:-[a-z\d-]*[fdm]|[+:])/iu.test(line);
    expect([mayReplace(line), looksReplacing(line)], JSON.stringify(line)).toEqual([may, looks]);
    found += Number(may) + Number(looks);
  }
  expect(found).toBeGreaterThan(1_000);
});
