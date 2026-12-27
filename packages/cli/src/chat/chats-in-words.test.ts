import { describe, expect, it } from "vitest";
import { copyInWords, foundInWords, nameInWords } from "./chats-in-words.js";
import type { SessionSearchHit, SessionSearchResult } from "./session-search.js";

const hit = (more: Partial<SessionSearchHit>): SessionSearchHit => ({
  sessionId: "chat-1bd44813-797b-482e-8e06-68aec2c4858f",
  recordId: "durable_run_1",
  createdAt: "2026-10-24T10:00:00Z",
  turns: 1,
  current: false,
  matches: [{ field: "content", snippet: "...and the giraffe\n helper checks it." }],
  totalMatches: 1,
  refs: { taskTreeReceiptIds: [], artifactIds: [], mergeReceiptIds: [], workflowReceipt: true },
  ...more,
});
const result = (
  hits: readonly SessionSearchHit[],
  sessionsMatched = hits.length,
): SessionSearchResult => ({
  query: "giraffe",
  sessionsSearched: 302,
  sessionsMatched,
  hits,
  truncated: sessionsMatched > hits.length,
});

describe("what a person reads about a whole chat", () => {
  it("says the name of a chat, a new one, and that it has none", () => {
    expect(nameInWords("Laptops", true)).toBe('\n  This chat is called "Laptops" now.\n');
    expect(nameInWords("Laptops", false)).toBe('\n  This chat is called "Laptops".\n');
    expect(nameInWords(undefined, true)).toBe("\n  This chat has no name of its own any more.\n");
    expect(nameInWords(undefined, false)).toBe(
      "\n  This chat has no name yet. /title and a few words give it one.\n",
    );
  });

  it("says where one is after a copy, in one line without ids", () => {
    expect(copyInWords({ ok: true, turns: 2 }, "fork-chat-1", false)).toBe(
      "\n  You are in a copy of the chat now. The chat itself stays as it is: /resume\n",
    );
    expect(copyInWords({ ok: true, turns: 1 }, "fork-chat-1", true)).toContain(
      "now, with its first 1 message. The chat",
    );
    expect(copyInWords({ ok: false, turns: 2, reason: "session_exists" }, "plan b", false)).toBe(
      "\n  No copy was made: there is a chat called plan b already. Give another name.\n",
    );
    expect(copyInWords({ ok: false, turns: 2, reason: "EACCES: no" }, "plan b", false)).toContain(
      "you are still in the same chat: EACCES: no.",
    );
  });

  it("names the chats that hold the words, without ids, and says how one is opened", () => {
    expect(foundInWords(result([hit({}), hit({ title: "Zoo", current: true })], 5))).toBe(
      [
        "",
        '  5 chats hold "giraffe":',
        "  2026-10-24",
        "    ...and the giraffe helper checks it.",
        "  Zoo · 2026-10-24 · this chat",
        "    ...and the giraffe helper checks it.",
        "  and 3 more.",
        "  To open one: /resume, and type the same words there.",
        "",
      ].join("\n"),
    );
    expect(
      foundInWords(
        result([hit({})]),
        new Map([[hit({}).sessionId, "why does the invoice show 0?"]]),
      ),
    ).toContain('\n  1 chat holds "giraffe":\n  why does the invoice show 0? · 2026-10-24\n');
    expect(foundInWords(result([]))).toBe(
      '\n  No saved chat holds "giraffe". Fewer or shorter words find more.\n',
    );
  });
});
