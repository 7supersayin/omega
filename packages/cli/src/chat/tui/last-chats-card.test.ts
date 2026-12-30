import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ChatSessionSummary } from "../session-controls.js";
import { cardFitsBeside, chatsAtStart } from "./components/Branding.js";
import { chatsForCard } from "./last-chat.js";
import { allChatsWords, cardPlace, mayHaveChats, sizeSaid, whenSaid } from "./last-chats-card.js";
import { insideMargins } from "./page.js";
import { rowsOfStart } from "./start-picture.js";

const NOW = new Date(2026, 11, 27, 9, 5);
const at = (...parts: [number, number, number, number, number]): string =>
  new Date(...parts).toISOString();
const NONE: ReadonlySet<string> = new Set();
const chat = (
  id: string,
  day: number,
  more: Partial<ChatSessionSummary> = {},
): ChatSessionSummary => ({
  id,
  turns: 2,
  current: false,
  createdAt: at(2026, 11, 1, 8, 0),
  updatedAt: at(2026, 11, day, 8, 0),
  firstMessage: `question ${id}`,
  ...more,
});

describe("the day of a chat", () => {
  it("is said as people say it", () => {
    expect(whenSaid(at(2026, 11, 27, 0, 0), NOW)).toBe("today");
    expect(whenSaid(at(2026, 11, 26, 23, 59), NOW)).toBe("yesterday");
    expect(whenSaid(at(2026, 11, 22, 11, 20), NOW)).toBe("Tuesday");
    expect(whenSaid(at(2026, 11, 20, 11, 20), NOW)).toBe("20 Dec");
    expect(whenSaid(at(2025, 11, 14, 11, 20), NOW)).toBe("14 Dec 2025");
    // The clock of another computer can be ahead.
    expect(whenSaid(at(2026, 11, 28, 11, 20), NOW)).toBe("28 Dec");
    expect(whenSaid("no time", NOW)).toBeUndefined();
    expect(whenSaid(undefined, NOW)).toBeUndefined();
  });
});

describe("the last chats of a folder", () => {
  it("are the four newest that no other window has open, and how many there are", () => {
    const card = chatsForCard(
      [
        chat("a", 3),
        chat("b", 9, { wasCutOff: true }),
        chat("open", 20),
        chat("c", 5),
        chat("d", 1),
        chat("now", 21, { current: true }),
      ],
      new Set(["open"]),
      NOW,
    );
    expect(card).toEqual({
      total: 4,
      chats: [
        { id: "b", name: "question b", wasCutOff: true, size: "2 messages", when: "9 Dec" },
        { id: "c", name: "question c", wasCutOff: false, size: "2 messages", when: "5 Dec" },
        { id: "a", name: "question a", wasCutOff: false, size: "2 messages", when: "3 Dec" },
        { id: "d", name: "question d", wasCutOff: false, size: "2 messages", when: "1 Dec" },
      ],
    });
    expect(allChatsWords(card!.total)).toBe("All 4 chats");
    expect(allChatsWords(4, 4)).toBe("All chats");
    expect(allChatsWords(5, 4)).toBe("All 5 chats");
    expect(allChatsWords(2)).toBe("All chats");
    expect(chatsForCard([chat("now", 21, { current: true })], NONE)).toBeUndefined();
  });

  it("say nothing that is not known", () => {
    expect(sizeSaid({ turns: 1 })).toBe("1 message");
    expect(sizeSaid({ turns: 0, turnsUnknown: true })).toBeUndefined();
  });

  it("are looked for only where chats were ever kept", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "omega-card-"));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    expect(mayHaveChats(folder)).toBe(false);
    mkdirSync(path.join(folder, ".omega", "chat-sessions.v2"), { recursive: true });
    expect(mayHaveChats(folder)).toBe(true);
    expect(mayHaveChats(path.join(folder, "gone"))).toBe(false);
  });
});

describe("the place of the card", () => {
  const place = (
    columns: number,
    rows: number,
    more: Partial<Parameters<typeof cardPlace>[0]> = {},
    news: readonly string[] = [],
  ) => {
    const size = "size" in more ? more.size : ("small" as const);
    return cardPlace({
      size,
      columns,
      rows,
      fitsBeside: cardFitsBeside(size, columns, news),
      ...more,
    });
  };

  it("is over the box, else one row: nothing stands beside the first lines", () => {
    expect(place(200, 50)).toBe("above");
    expect(place(100, 36)).toBe("row");
    expect(place(80, 42)).toBe("above");
  });

  it("is over the box without a star, where a menu has room too", () => {
    expect(place(80, 30, { size: undefined })).toBe("above");
    expect(place(80, 29, { size: undefined })).toBe("row");
    expect(place(49, 50, { size: undefined })).toBe("row");
  });

  it("is below the first lines on the full-screen start, with as many chats as have room", () => {
    const at = (columns: number, rows: number, news: readonly string[] = [], notice?: string) => {
      const { place, chats, isAiry } = chatsAtStart({ columns, rows, news, notice });
      return `${place} ${chats}${isAiry ? " airy" : ""}`;
    };
    expect(at(200, 50)).toBe("below 4");
    expect(at(120, 36)).toBe("below 4");
    expect(at(80, 24)).toBe("below 4");
    expect(at(80, 24, ["one", "two", "three"])).toBe("below 4");
    expect(at(80, 18)).toBe("below 4");
    expect(at(80, 16)).toBe("below 3"); // what stands there in any case needs the rows
    expect(at(80, 16, ["one"])).toBe("below 2");
    expect(at(80, 15, ["one"])).toBe("row 0");
    expect(at(80, 16, [], "It sends usage data.")).toBe("row 0");
    expect(at(49, 50)).toBe("row 0");
  });

  it("never lets the start reach the rows over the message box", () => {
    for (let rows = 12; rows <= 60; rows += 1)
      for (let columns = 40; columns <= 240; columns += 5)
        for (const news of [[], ["one"], ["one", "two", "three"]]) {
          const { place, chats } = chatsAtStart({ columns, rows, news });
          if (place === "row") continue;
          const safety = Math.ceil(86 / insideMargins(columns));
          const words = 1 + safety + (news.length === 0 ? 0 : 1);
          // The empty row, the title, the chats, the way to all, the keys; the hint over the box is not there then.
          expect(words + 1 + 1 + chats + 2, `${columns}x${rows} ${news.length} ${place} ${chats}`).toBeLessThanOrEqual(
            rowsOfStart(undefined, columns, rows) + 2,
          );
        }
  });

  it("is never beside them", () => {
    for (const size of ["small", "large", undefined] as const) expect(cardFitsBeside(size, 200, [])).toBe(false);
  });
});
