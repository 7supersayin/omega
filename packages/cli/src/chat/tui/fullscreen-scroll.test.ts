import { describe, expect, it } from "vitest";
import { CHAT_START, ChatScroll, estimateMessageLines, RUNNING_ANSWER, type DrawnItem } from "./fullscreen-scroll.js";
import { thumbOf } from "./scroll-rows.js";
import type { TuiMessage } from "./types.js";

const msg = (id: string, role: TuiMessage["role"], text: string): TuiMessage => ({ id, role, text });
const KEY = "80:compact";

/** A chat whose messages really are as high as `rows` says, laid out the way the hook does it. */
class Page {
  readonly scroll: ChatScroll;
  running = 0;
  top = 0;
  drawn: DrawnItem[] = [];
  columnRows = 0;
  messages: TuiMessage[] = [];
  rows = new Map<string, number>();
  /** Empty rows above every message that belong to it. */
  above = 0;
  hasEdge = false;
  constructor(readonly view: number) {
    this.scroll = new ChatScroll(view);
  }
  add(id: string, rows: number, role: TuiMessage["role"] = "assistant"): this {
    this.messages = [...this.messages, msg(id, role, id)];
    this.rows.set(id, rows);
    return this;
  }
  /** Frames until nothing more is asked for. */
  frame(columns = 80): this {
    for (let round = 0; round < 8; round += 1) {
      this.scroll.setMessages(this.messages, columns, "compact");
      const { start, end, gap } = this.scroll.window();
      let top = 0;
      this.drawn = [];
      for (const message of this.messages.slice(start, end)) {
        this.drawn.push({ id: message.id, top, rows: this.rows.get(message.id)!, above: this.above, hasEdge: this.hasEdge });
        top += this.rows.get(message.id)!;
      }
      top += gap;
      this.drawn.push({ id: RUNNING_ANSWER, top, rows: this.running });
      this.columnRows = top + this.running;
      this.top = this.scroll.layout(this.drawn, this.columnRows, this.view);
      const next = this.scroll.window();
      if (next.start >= start && next.end <= end) return this;
    }
    throw new Error("never settles");
  }
  /** The row that stands at the top of the window: "<message>:<its row>". */
  firstRow(): string {
    const item = this.drawn.filter((one) => one.top + this.top <= 0 && one.rows > 0).at(-1)!;
    return `${item.id}:${-(item.top + this.top)}`;
  }
}

describe("ChatScroll", () => {
  it("begins a chat that fits at the top of the window, and does not scroll", () => {
    const page = new Page(20).add("a", 3).add("b", 5).frame();
    expect(page.top).toBe(0);
    page.scroll.scrollBy(3);
    expect(page.frame().scroll.atEnd).toBe(true);
    expect(page.scroll.saysNews).toBe(false);
  });

  it("moves nothing but by the rows that have no room, while an answer grows past the height of the window", () => {
    const page = new Page(10).add("you", 2, "user");
    const tops: number[] = [];
    for (page.running = 0; page.running <= 12; page.running += 1) tops.push(page.frame().top);
    expect(tops).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, -1, -2, -3, -4]);
  });

  it("holds the start at its place as long as it stands there alone, also where a list leaves it too few rows", () => {
    const page = new Page(10).add(CHAT_START.id, 14, "system").frame();
    expect(page.top).toBe(0);
    page.add("said", 2, "user").frame();
    expect(page.top).toBe(-6);
  });

  it("scrolls one tall answer row by row, from its last row to its first, and back to the end", () => {
    const page = new Page(10).add("you", 2, "user").add("tall", 40).frame();
    expect(page.firstRow()).toBe("tall:30");
    const seen: string[] = [];
    for (let step = 0; step < 32; step += 1) {
      page.scroll.scrollBy(1);
      seen.push(page.frame().firstRow());
    }
    expect(seen).toEqual([...Array.from({ length: 30 }, (_, row) => `tall:${29 - row}`), "you:1", "you:0"]);
    page.scroll.scrollBy(5);
    expect(page.frame().firstRow()).toBe("you:0");
    page.scroll.scrollBy(-31);
    expect(page.frame().firstRow()).toBe("tall:29");
    page.scroll.scrollBy(-1);
    expect(page.frame().scroll.atEnd).toBe(true);
  });

  describe("the own message to which the text belongs", () => {
    const chat = (): Page =>
      new Page(10).add("first", 3, "user").add("a1", 30).add("second", 3, "user").add("a2", 12).add("/cost", 2, "user").add("cost", 3, "system").add("a3", 30).frame();

    it("is known in every row once its first one has left the window, and none while that can be seen", () => {
      const page = chat();
      const seen: (string | undefined)[] = [];
      for (let step = 0; step < 90; step += 1) {
        const above = page.scroll.ownMessageAbove()?.id;
        const isSeen = (id: string): boolean => page.drawn.some((item) => item.id === id && item.top + page.top >= 0 && item.top + page.top < 10);
        if (above !== undefined) expect(isSeen(above), `${above} at ${page.firstRow()}`).toBe(false);
        if (seen.at(-1) !== above || seen.length === 0) seen.push(above);
        page.scroll.scrollBy(1);
        page.frame();
      }
      // A command in the middle of an answer is not what the answer is about.
      expect(seen).toEqual(["second", undefined, "first", undefined]);
    });

    it("the next one takes its place where its first row reaches the top", () => {
      const page = chat();
      page.scroll.toOwnMessage("up");
      expect(page.frame().firstRow()).toBe("second:0");
      page.scroll.scrollBy(1);
      expect(page.frame().firstRow()).toBe("a1:29");
      expect(page.scroll.ownMessageAbove()?.id).toBe("first");
      page.scroll.scrollBy(-1);
      expect(page.frame().scroll.ownMessageAbove()).toBeUndefined();
    });

    it("can be gone to, one by one, and behind the last one is the end", () => {
      const page = chat();
      const go = (direction: "up" | "down"): string => {
        page.scroll.toOwnMessage(direction);
        page.frame();
        return page.scroll.atEnd ? "end" : page.firstRow();
      };
      expect([go("up"), go("up"), go("up")]).toEqual(["second:0", "first:0", "first:0"]);
      expect([go("down"), go("down"), go("down")]).toEqual(["second:0", "end", "end"]);
      page.scroll.toOwnMessage("up");
      page.frame().scroll.scrollBy(-2); // in the middle of it: up goes to its beginning
      page.frame();
      expect(go("up")).toBe("second:0");
    });

    it("an empty row above a message is no part of it: the one before stays until the words are at the top, and going there leaves it out", () => {
      const page = chat();
      page.above = 1;
      page.frame().scroll.toOwnMessage("up");
      expect(page.frame().firstRow()).toBe("second:1");
      expect(page.scroll.ownMessageAbove()).toBeUndefined();
      // Its empty row at the top: the one before is not put over it.
      page.scroll.scrollBy(1);
      expect(page.frame().scroll.ownMessageAbove()).toBeUndefined();
      page.scroll.scrollBy(1);
      expect(page.frame().scroll.ownMessageAbove()?.id).toBe("first");
      page.scroll.scrollBy(-3);
      expect(page.frame().firstRow()).toBe("second:2");
      expect(page.scroll.ownMessageAbove()?.id).toBe("second");
      page.scroll.toOwnMessage("up");
      page.frame().scroll.toOwnMessage("up");
      expect(page.frame().firstRow()).toBe("first:1");
    });

    it("one that begins with the edge of its surface says itself until its words are gone", () => {
      const page = chat();
      page.above = 1;
      page.hasEdge = true;
      page.frame().scroll.toOwnMessage("up");
      expect(page.frame().firstRow()).toBe("second:1");
      page.scroll.scrollBy(-1);
      expect(page.frame().firstRow()).toBe("second:2");
      expect(page.scroll.ownMessageAbove()).toBeUndefined();
      page.scroll.scrollBy(-1);
      expect(page.frame().scroll.ownMessageAbove()?.id).toBe("second");
      // From where its words are the first row, going up is going to the one before.
      page.scroll.scrollBy(1);
      page.frame().scroll.toOwnMessage("up");
      expect(page.frame().firstRow()).toBe("first:1");
    });

    it("at the newest line only the last one counts, or one that the upper edge goes through", () => {
      const page = new Page(10).add("first", 3, "user").add("a1", 30).add("last", 2, "user").add("a2", 4).frame();
      expect([page.scroll.atEnd, page.firstRow()]).toEqual([true, "a1:26"]);
      expect(page.scroll.ownMessageAbove()).toBeUndefined();
      page.scroll.scrollBy(1);
      expect(page.frame().scroll.ownMessageAbove()?.id).toBe("first");
      page.scroll.toEnd();
      page.add("a3", 5).frame();
      expect(page.scroll.ownMessageAbove()?.id).toBe("last");
      const cut = new Page(10).add("long", 30, "user").add("a1", 3).add("last", 2, "user").add("a2", 2).frame();
      expect([cut.scroll.atEnd, cut.scroll.ownMessageAbove()?.id]).toEqual([true, "long"]);
    });

    it("costs the same in a chat of ten thousand steps", () => {
      const page = new Page(20);
      for (let i = 0; i < 10_000; i += 1) page.add(`m${i}`, 3, i % 50 === 0 ? "user" : "tool");
      page.frame();
      expect(page.scroll.ownMessageAbove()?.id).toBe("m9950");
      page.scroll.toOwnMessage("up");
      page.frame();
      for (let step = 0; step < 100; step += 1) page.scroll.toOwnMessage("up"), page.frame();
      expect(page.firstRow()).toBe("m4950:0");
    });
  });

  it("draws only what is around the window, however far up and however long the chat", () => {
    const page = new Page(20);
    for (let i = 0; i < 2000; i += 1) page.add(`m${i}`, 4);
    page.frame();
    for (const rows of [0, 20, 400, 3000]) {
      page.scroll.scrollBy(rows);
      page.frame();
      expect(page.drawn.reduce((sum, item) => sum + item.rows, 0), `${rows} rows up`).toBeLessThanOrEqual(5 * 20);
    }
  });

  it("keeps the row that is read when messages come, grow, and turn out higher than expected", () => {
    const page = new Page(10).add("a", 30).add("b", 30).frame();
    page.scroll.scrollBy(25);
    const place = page.frame().firstRow();
    page.add("late", 77).frame();
    expect(page.firstRow()).toBe(place);
    page.running = 9;
    expect(page.frame().firstRow()).toBe(place);
    page.rows.set("b", 55);
    expect(page.frame().firstRow()).toBe(place);
  });

  it("goes on at the same row when the answer one reads in is finished", () => {
    const page = new Page(10).add("you", 3, "user");
    page.running = 40;
    page.frame();
    page.scroll.scrollBy(12);
    expect(page.frame().firstRow()).toBe(`${RUNNING_ANSWER}:18`);
    page.running = 60;
    expect(page.frame().firstRow()).toBe(`${RUNNING_ANSWER}:18`);
    // A row about a step comes in the same render, above the answer.
    page.running = 0;
    page.add("steps", 2, "system").add("answer", 60);
    expect(page.frame().firstRow()).toBe("answer:18");
  });

  it("follows the running answer at the end, also when it is finished", () => {
    const page = new Page(10).add("you", 3, "user");
    for (page.running = 1; page.running < 30; page.running += 1) {
      page.frame();
      expect(page.top + page.columnRows, "the newest row is in the window, and its last one as soon as there are enough").toBe(Math.min(10, 3 + page.running));
    }
    page.running = 0;
    page.add("answer", 29).frame();
    expect(page.scroll.atEnd).toBe(true);
    expect(page.firstRow()).toBe("answer:19");
  });

  it("says that there is a new message when an answer is finished below, and nothing for the text that only grows", () => {
    const page = new Page(10).add("a", 50);
    page.running = 8;
    page.frame();
    page.scroll.scrollBy(20);
    const top = page.frame().firstRow();
    expect([page.scroll.isUp, page.scroll.saysNews]).toEqual([true, false]);
    page.running = 30;
    expect(page.frame().scroll.saysNews, "it was being written when the end was left").toBe(false);
    page.running = 0;
    page.add("answer", 30).frame();
    expect(page.scroll.saysNews).toBe(true);
    expect(page.firstRow(), "nothing moves for it").toBe(top);
    page.scroll.toEnd();
    expect(page.frame().scroll.saysNews).toBe(false);
    page.scroll.scrollBy(5);
    expect(page.frame().scroll.saysNews, "it was seen at the end").toBe(false);
  });

  it("does not say it of the answer that one reads, and no more once one has come down to its beginning", () => {
    const page = new Page(10).add("a", 50);
    page.running = 40;
    page.frame();
    page.scroll.scrollBy(20);
    page.frame();
    page.running = 0;
    page.add("answer", 40).frame();
    expect(page.scroll.isUp).toBe(true);
    expect(page.scroll.saysNews, "one reads in it").toBe(false);
    page.scroll.scrollBy(30);
    page.add("next", 40).frame();
    expect(page.scroll.saysNews).toBe(true);
    for (const by of [35, 7, 13]) page.frame().scroll.scrollBy(-by);
    expect(page.frame().firstRow()).toBe("answer:35");
    expect(page.scroll.saysNews, "it begins in the window").toBe(false);
    page.scroll.scrollBy(30);
    expect(page.frame().scroll.saysNews, "it was read").toBe(false);
  });

  it("says it when a new answer begins, and not for steps, for the own words or for a row of the program", () => {
    const page = new Page(10).add("a", 50).frame();
    page.scroll.scrollBy(20);
    page.add("steps", 4, "tool").add("next", 3, "user").add("/cost", 2, "user").add("note", 1, "system").frame();
    expect([page.scroll.isUp, page.scroll.saysNews]).toEqual([true, false]);
    page.running = 1;
    expect(page.frame().scroll.saysNews).toBe(true);
  });

  it("knows what is new also when the steps of a finished answer were folded together meanwhile", () => {
    const page = new Page(10).add("a", 50);
    for (let i = 0; i < 20; i += 1) page.add(`step${i}`, 2, "tool");
    page.frame();
    page.scroll.scrollBy(60);
    page.frame();
    page.messages = [page.messages[0]!, page.messages.at(-1)!];
    page.add("answer", 8).frame();
    expect(page.scroll.saysNews).toBe(true);
  });

  it("goes with what has moved within its message, and stays the place that somebody holds", () => {
    const page = new Page(10).add("a", 40).add("b", 30).frame();
    page.scroll.scrollBy(10);
    expect(page.frame().firstRow()).toBe("b:10");
    page.scroll.follow(4);
    expect(page.frame().firstRow()).toBe("b:14");
    page.scroll.follow(-20);
    expect(page.frame().firstRow()).toBe("a:34");
    page.scroll.toEnd();
    page.frame().scroll.follow(3);
    expect(page.frame().scroll.atEnd).toBe(true);
    page.scroll.hold(true, false, true);
    page.frame().scroll.follow(-2);
    expect(page.frame().firstRow()).toBe("b:18");
    page.scroll.hold(false);
    expect(page.frame().scroll.atEnd, "it was held at the end, so it follows again").toBe(true);
  });

  it("says that there is a new message when the button is held and the pointer rests, and nothing moves for it", () => {
    const page = new Page(10).add("a", 40).frame();
    page.scroll.hold(true, false, true);
    expect(page.scroll.rest(true)).toBe(true);
    expect(page.frame().scroll.saysNews, "nothing is newer yet").toBe(false);
    page.add("b", 6).frame();
    expect(page.scroll.saysNews).toBe(true);
    expect(page.firstRow()).toBe("a:30");
    expect(page.scroll.rest(false)).toBe(true);
    expect(page.frame().scroll.saysNews).toBe(false);
    expect(page.firstRow()).toBe("a:30");
    page.scroll.hold(false);
    expect(page.scroll.rest(true), "nobody holds it").toBe(false);
  });

  it("stays the place that somebody holds also when what is held moves exactly to the end", () => {
    const page = new Page(10).add("a", 40).frame();
    page.scroll.hold(true, false, true);
    page.rows.set("a", 44);
    page.frame().scroll.follow(4);
    expect(page.frame().firstRow()).toBe("a:34");
    page.rows.set("a", 50);
    expect(page.frame().firstRow()).toBe("a:34");
    page.scroll.hold(false);
    expect(page.frame().scroll.atEnd).toBe(true);
  });

  it("says nothing of a new message while a button is held at the end, but does while a search holds the chat", () => {
    for (const isByHand of [true, false]) {
      const page = new Page(10).add("you", 2, "user").add("a", 40).frame();
      page.scroll.hold(true, false, isByHand);
      page.add("more", 6).frame();
      expect(page.scroll.saysNews).toBe(!isByHand);
    }
  });

  it("finds the same words again in another width", () => {
    const page = new Page(10).add("a", 40).add("b", 40).frame();
    page.scroll.scrollBy(50);
    expect(page.frame().firstRow()).toBe("a:20");
    page.rows.set("a", 80);
    page.rows.set("b", 80);
    expect(page.frame(40).firstRow()).toBe("a:40");
  });

  it("goes to the nearest older message when the one that is read is gone", () => {
    const page = new Page(10).add("a", 20).add("b", 20).add("c", 20).frame();
    page.scroll.scrollBy(25);
    expect(page.frame().firstRow()).toBe("b:5");
    page.messages = page.messages.filter((message) => message.id !== "b");
    expect(page.frame().firstRow()).toBe("a:0");
    page.messages = [];
    page.add("new", 3);
    expect(page.frame().scroll.atEnd).toBe(true);
  });
});

describe("the place in the whole chat", () => {
  /** Each message is far higher or lower than its words let one guess. */
  const uneven = (): Page => {
    const page = new Page(20);
    for (let at = 0; at < 60; at += 1) page.add(`m${at}`, at % 3 === 0 ? 90 : 1, at % 4 === 0 ? "user" : "assistant");
    return page.frame();
  };
  const thumb = (page: Page) => thumbOf(page.scroll.placeInAll()!, 19)!;

  it("is known only while one reads further up", () => {
    const page = uneven();
    expect(page.scroll.placeInAll()).toBeUndefined();
    page.scroll.scrollBy(1);
    expect(page.frame().scroll.placeInAll()).toBeDefined();
    page.scroll.toEnd();
    expect(page.frame().scroll.placeInAll()).toBeUndefined();
  });

  it("goes one way with the hand, a row at a time, also when a height turns out to be another one than was guessed", () => {
    const page = uneven();
    const places: number[] = [];
    const sizes = new Set<number>();
    page.scroll.scrollBy(1);
    for (let step = 0; !(page.frame().firstRow() === "m0:0"); step += 1) {
      expect(step).toBeLessThan(3_000);
      const { from, to } = thumb(page);
      places.push(from);
      sizes.add(to - from);
      page.scroll.scrollBy(1);
    }
    places.push(thumb(page).from);
    const steps = places.slice(1).map((place, at) => places[at]! - place);
    expect(Math.min(...steps), "never against the hand").toBeGreaterThanOrEqual(0);
    expect(Math.max(...steps), "never a jump").toBe(1);
    expect([places[0], places.at(-1)]).toEqual([16, 0]);
    expect(sizes.size).toBe(1);
    // And down again the same way.
    const above = [page.scroll.placeInAll()!.above];
    for (let step = 0; step < 700; step += 1) {
      page.scroll.scrollBy(-1);
      above.push(page.frame().scroll.placeInAll()!.above);
    }
    expect(above.every((rows, at) => at === 0 || rows > above[at - 1]!)).toBe(true);
  });

  it("the thumb that is held stands where the hand has it, also over messages that were never drawn", () => {
    const page = uneven();
    page.scroll.scrollBy(1);
    page.frame();
    const last = 19 - (thumb(page).to - thumb(page).from);
    for (const row of [...Array.from({ length: last }, (_, at) => last - 1 - at), 5, 9, 1]) {
      page.scroll.toPart(row / last);
      expect(Math.abs(thumb(page.frame()).from - row), `row ${row}`).toBeLessThanOrEqual(1);
    }
    page.scroll.toPart(0);
    expect(page.frame().firstRow()).toBe("m0:0");
    page.scroll.toPart(1);
    expect(page.frame().scroll.atEnd).toBe(true);
    page.running = 300;
    page.frame().scroll.toPart(0.95);
    expect(page.frame().firstRow()).toMatch(/^running-answer:/u);
  });

  it("stays the same for what stands above when an answer is written and finished below", () => {
    const page = uneven();
    page.scroll.scrollBy(60);
    const { above, all } = page.frame().scroll.placeInAll()!;
    page.running = 30;
    expect(page.frame().scroll.placeInAll()).toMatchObject({ above, all: all + 30 });
    page.running = 0;
    page.add("answer", 30);
    expect(page.frame().scroll.placeInAll()).toMatchObject({ above, all: all + 30 });
  });
});

/** A window with a message box below the chat and, while Omega works, the live block between the two. */
class Working {
  readonly scroll = new ChatScroll(20);
  live = 0;
  /** Rows that an open list or a higher box takes. */
  list = 0;
  running = 0;
  /** Rows of the steps in the live block, and whether words are being written in the row below them. */
  steps = 0;
  words = false;
  /** Empty rows above the first words of a message. */
  above: number | undefined;
  /** The row below the last one of the chat. */
  end = 0;
  columns = 80;
  top = 0;
  messages: TuiMessage[] = [];
  private readonly rows = new Map<string, number>();
  private places = new Map<string, number>();
  constructor(public window: number) {}
  add(id: string, rows: number, role: TuiMessage["role"] = "assistant"): this {
    this.messages = [...this.messages, msg(id, role, id)];
    this.rows.set(id, rows);
    return this;
  }
  frame(): this {
    this.scroll.setMessages(this.messages, this.columns, "compact");
    const { start, end } = this.scroll.window();
    const drawn: DrawnItem[] = [];
    let top = 0;
    for (const { id } of this.messages.slice(start, end)) {
      drawn.push({ id, top, rows: this.rows.get(id)! });
      top += this.rows.get(id)!;
    }
    drawn.push({ id: RUNNING_ANSWER, top, rows: this.running });
    const free = this.window - 5 - this.live - this.list;
    const { steps, words } = this;
    this.top = this.scroll.layout(drawn, top + this.running, free, {
      rows: this.live, window: this.window, hasSteps: steps > 0, hasWords: words, ...(this.above === undefined ? {} : { firstWords: () => this.above }),
    });
    this.end = this.top + top + this.running;
    // They stand right below the text, and below them the words that are being written.
    if (steps > 0) this.scroll.wordsStandAt(words ? Math.min(this.end, free) + steps : undefined);
    this.places = new Map(drawn.map((item) => [item.id, item.top + this.top]));
    return this;
  }
  /** The row of the window in which it begins. */
  at(id: string): number | undefined {
    return this.places.get(id);
  }
  /** One question and its answer, in the frames in which they come. */
  turn(name: string, rows = 2, live = 3): this {
    this.add(`${name}?`, 3, "user").frame();
    this.live = live;
    this.frame();
    for (this.running = 1; this.running < rows; this.running += 1) this.frame();
    this.frame();
    [this.live, this.running] = [0, 0];
    return this.add(name, rows).frame();
  }
}

describe("when an answer is finished and the live row leaves", () => {
  const filled = (window = 24): Working => new Working(window).add("long", 40).frame();

  it.each([24, 30, 50])("no text goes down in a window of %i rows, ten answers long", (rows) => {
    const chat = filled(rows);
    let before = new Map<string, number>();
    const frame = chat.frame.bind(chat);
    chat.frame = () => {
      frame();
      for (const [id, row] of before) expect(chat.at(id) ?? row, id).toBeLessThanOrEqual(row);
      before = new Map(chat.messages.flatMap(({ id }) => (chat.at(id) === undefined ? [] : [[id, chat.at(id)!] as const])));
      return chat;
    };
    for (let n = 0; n < 10; n += 1) chat.turn(`a${n}`);
    // The last answer ends three rows above the lower edge, not three for each of them.
    expect(chat.at("a9")! + 2).toBe(rows - 5 - 3);
  });

  it("they go back to the chat at once in a window of 23 rows", () => {
    const chat = filled(23).turn("a");
    expect(chat.at("a")! + 2).toBe(23 - 5);
  });

  it("what is new takes the empty rows first, then the text goes up", () => {
    const chat = filled().turn("a");
    const at = chat.at("a")!;
    chat.add("a short note", 2, "system").frame();
    expect(chat.at("a")).toBe(at);
    chat.add("another", 4, "system").frame();
    expect(chat.at("a")).toBe(at - 3); // one row was left
  });

  it("a list or a higher box takes them first, and the text is back in its row afterwards", () => {
    const chat = filled().turn("a");
    const at = chat.at("a")!;
    for (const [rows, moved] of [[2, 0], [3, 0], [9, 6], [0, 0]] as const) {
      chat.list = rows;
      expect(chat.frame().at("a"), `${rows} rows`).toBe(at - moved);
    }
  });

  it("a box that was higher at that moment changes nothing", () => {
    const chat = filled().add("a?", 3, "user");
    [chat.live, chat.list] = [3, 2];
    chat.frame();
    const at = chat.at("a?")!;
    chat.live = 0;
    expect(chat.add("a", 1).frame().at("a?")).toBe(at);
    expect(chat.frame().at("a?")).toBe(at);
    chat.list = 0; // it gives back what it had taken, and three rows stay empty
    expect(chat.frame().at("a")! + 1).toBe(24 - 5 - 3);
  });

  it("an answer that ends below an open list moves nothing, and the list gives its own rows back", () => {
    const chat = filled().add("a?", 3, "user");
    chat.live = 3;
    const at = chat.frame().at("a?")!;
    chat.list = 9;
    const pushed = chat.frame().at("a?")!;
    expect(pushed).toBe(at - 9);
    chat.live = 0;
    for (let n = 0; n < 3; n += 1) expect(chat.frame().at("a?")).toBe(pushed);
    chat.list = 0;
    expect(chat.frame().at("a?")).toBe(at);
  });

  it("a question that takes the place of the live row gives everything back, also when nothing works on after it", () => {
    for (const live of [3, 0]) {
      const chat = filled().add("a?", 3, "user");
      chat.live = 3;
      const at = chat.frame().at("a?")!;
      [chat.live, chat.list] = [0, 9];
      expect(chat.frame().at("a?")).toBe(at - 6);
      [chat.live, chat.list] = [live, 0];
      expect(chat.frame().at("a?"), `${live} rows for the live row`).toBe(at);
    }
  });

  it.each([[24, 4], [30, 5], [50, 8]])("steps that fold into one row leave a sixth of a window of %i rows empty at most: %i rows", (rows, most) => {
    const chat = filled(rows).add("a?", 3, "user");
    chat.live = 14;
    const at = chat.frame().at("a?")!;
    chat.live = 0;
    chat.add("Ran 3 commands", 2, "tool").add("a", 2);
    // Ten rows are free. What is more than that goes back in the picture in which the steps fold, and nothing moves after it.
    for (let n = 0; n < 3; n += 1) {
      chat.frame();
      expect(chat.at("a")! + 2).toBe(rows - 5 - most);
      expect(chat.at("a?")).toBe(at + 10 - most);
    }
    chat.turn("b");
    expect(chat.at("b")! + 2).toBe(rows - 5 - 3);
  });

  it("they leave no more than that empty above an open list either", () => {
    const chat = filled().add("a?", 3, "user");
    [chat.live, chat.list] = [9, 2];
    chat.frame();
    chat.live = 0;
    for (let n = 0; n < 2; n += 1) expect(chat.frame().at("a?")! + 3).toBe(24 - 5 - 2 - 4);
  });

  it("scrolling up goes over the empty rows first", () => {
    const chat = filled().turn("a");
    const at = chat.at("a")!;
    expect(chat.scroll.scrollBy(2)).toBe(true);
    expect(chat.frame().at("a")).toBe(at + 2);
    expect(chat.scroll.scrollBy(2)).toBe(true);
    expect(chat.frame().at("a")).toBe(at + 4);
    expect(chat.scroll.atEnd).toBe(false);
  });

  it("who reads further up stays there, and finds no empty rows at the end", () => {
    const chat = filled().add("a?", 3, "user");
    chat.live = 3;
    chat.frame().scroll.scrollBy(12);
    const at = chat.frame().at("long");
    chat.live = 0;
    expect(chat.add("a", 2).frame().at("long")).toBe(at);
    chat.scroll.toEnd();
    expect(chat.frame().at("a")! + 2).toBe(24 - 5);
  });

  it("another size of the window counts anew", () => {
    for (const [columns, window] of [[100, 24], [80, 40]] as const) {
      const chat = filled().turn("a");
      [chat.columns, chat.window] = [columns, window];
      expect(chat.frame().at("a")! + 2, `${columns} by ${window}`).toBe(window - 5);
    }
  });

  it("a high list that closes over short messages leaves the last one at the lower edge, from the first picture on", () => {
    const chat = new Working(24);
    for (let n = 0; n < 12; n += 1) chat.add(`m${n}`, 3);
    const at = chat.frame().at("m11");
    chat.list = 15;
    chat.frame();
    chat.list = 0;
    expect(chat.frame().at("m0")).toBeUndefined();
    expect(chat.at("m11")).toBe(at);
    expect(chat.frame().at("m11")).toBe(at);
  });

  describe("the words below the steps are the answer", () => {
    /** A question, five steps, and words below them; then the steps go and the answer has so many rows. Returns the row of the words. */
    const answered = (chat: Working, rows = 3): number => {
      chat.add(`q${chat.messages.length}`, 3, "user").frame();
      [chat.live, chat.steps] = [10, 5];
      chat.frame();
      chat.words = true;
      chat.frame();
      const at = Math.min(chat.end, chat.window - 5 - chat.live) + 5;
      [chat.live, chat.steps, chat.words, chat.running, chat.above] = [3, 0, false, rows, 1];
      chat.frame();
      return at;
    };

    it.each([24, 40, 61])("their row stays, in a window of %i rows whose chat is short", (window) => {
      const chat = new Working(window);
      const at = answered(chat);
      expect(chat.at(RUNNING_ANSWER)! + 1).toBe(at);
      // What stands above it comes down to it. It goes on below, and nothing of it moves again: not when it ends, nor with the next question.
      expect(chat.at("q0")! + 3).toBe(chat.at(RUNNING_ANSWER));
      const top = chat.top;
      [chat.running, chat.live] = [0, 0];
      chat.add("a", 3).frame();
      expect(chat.at("a")! + 1).toBe(at);
      chat.add("next", 3, "user").frame();
      expect(chat.top).toBe(top);
    });

    it("in a full window it goes up only by the rows for which there is no room below it", () => {
      // The rows of an empty one and of the words, and two more that were free above the live row.
      for (const [rows, up] of [[2, 0], [3, 0], [4, 1], [5, 2]] as const) {
        const chat = filled(40);
        const at = answered(chat, rows);
        expect(at - (chat.at(RUNNING_ANSWER)! + 1), `${rows} rows`).toBe(up);
      }
    });

    it("rows that stay free below it until it has grown into them do not close by themselves", () => {
      // A command has just closed its card: its rows are kept below the words, so that the live row stays where it is.
      const chat = filled(30).add("q", 3, "user");
      [chat.live, chat.steps, chat.words] = [16, 4, true];
      chat.frame();
      const at = Math.min(chat.end, 30 - 5 - 16) + 4;
      [chat.live, chat.steps, chat.words, chat.running, chat.above] = [3, 0, false, 2, 1];
      for (let n = 0; n < 3; n += 1) expect(chat.frame().at(RUNNING_ANSWER)! + 1, `picture ${n}`).toBe(at);
      for (; chat.end < 30 - 5 - 3; chat.running += 1) expect(chat.frame().at(RUNNING_ANSWER)! + 1, `${chat.running} rows`).toBe(at);
    });

    it("an answer that comes as a message, one picture after the steps have gone, stands there too", () => {
      const chat = new Working(40).add("q", 3, "user");
      [chat.live, chat.steps, chat.words] = [10, 5, true];
      chat.frame();
      const at = chat.end + 5;
      [chat.live, chat.steps, chat.words, chat.above] = [0, 0, false, 1];
      chat.frame();
      expect(chat.at("q")).toBe(0);
      chat.add("a", 2).frame();
      expect(chat.at("a")! + 1).toBe(at);
    });

    it("a sentence that turns out to stand between two steps moves nothing", () => {
      const chat = new Working(40).add("q", 3, "user");
      [chat.live, chat.steps, chat.words] = [10, 5, true];
      chat.frame();
      chat.words = false;
      chat.frame();
      [chat.live, chat.steps] = [3, 0];
      chat.add("a", 2).frame();
      expect([chat.at("q"), chat.at("a")]).toEqual([0, 3]);
    });

    it("the free rows above the chat are used up when it grows, and never come back", () => {
      const chat = new Working(40);
      answered(chat);
      const { top } = chat;
      expect(top).toBeGreaterThan(0);
      for (const rows of [20, 27, 30, 31]) {
        chat.running = rows;
        chat.frame();
        expect(chat.top, `${rows} rows`).toBe(Math.min(top, 40 - 5 - 3 - 3 - rows));
      }
    });

    it("a list that opens pushes the chat up, and it is back afterwards", () => {
      const chat = new Working(40);
      answered(chat);
      const { top } = chat;
      chat.list = 25;
      expect(chat.frame().top).toBeLessThan(top);
      chat.list = 0;
      expect(chat.frame().top).toBe(top);
    });

    it("another chat and another size of the window begin at the top", () => {
      for (const change of ["chat", "columns", "window"]) {
        const chat = new Working(40);
        answered(chat);
        expect(chat.top).toBeGreaterThan(0);
        if (change === "chat") chat.messages = [];
        if (change === "columns") chat.columns = 100;
        if (change === "window") chat.window = 50;
        expect(chat.add("other", 2).frame().top, change).toBe(0);
      }
    });

    it("marking with the mouse holds a chat with free rows above it", () => {
      const chat = new Working(40);
      answered(chat);
      const { top } = chat;
      chat.scroll.hold(true, false, true);
      expect(chat.frame().top).toBe(top);
      chat.scroll.hold(false, false, true);
      expect(chat.frame().top).toBe(top);
    });

    it("who reads further up stays there when the steps go", () => {
      const chat = filled(40).add("q", 3, "user");
      [chat.live, chat.steps, chat.words] = [10, 5, true];
      chat.frame().scroll.scrollBy(12);
      const at = chat.frame().at("long");
      [chat.live, chat.steps, chat.words, chat.running] = [3, 0, false, 3];
      expect(chat.frame().at("long")).toBe(at);
    });
  });

  it("a chat that is lower than the window still begins at its top", () => {
    const chat = new Working(40).turn("a").turn("b");
    expect([chat.top, chat.at("b")]).toEqual([0, 8]);
  });

  it("pins at the top and shows New message when the person wheels up before an overflowing answer lands on a tall viewport", () => {
    const page = new Page(55)
      .add("start", 4, "system")
      .add("u1", 4, "user")
      .add("a1", 20)
      .add("u2", 4, "user")
      .add("a2", 15)
      .add("u3", 4, "user");
    page.running = 2; // 53 rows total <= 55 viewport height
    page.frame();
    expect(page.scroll.atEnd).toBe(true);

    // Person wheels up 28 times while Omega is still thinking and the chat fits in the tall window.
    for (let i = 0; i < 28; i += 1) page.scroll.scrollBy(3);
    page.frame();

    // A 16-row answer now lands (67 rows > 55 viewport height): stays pinned at top with New message!
    page.running = 0;
    page.add("a3", 16).frame();
    expect(page.scroll.isUp).toBe(true);
    expect(page.scroll.saysNews).toBe(true);
    expect(page.firstRow()).toBe("start:0");

    // Scrolling down clears New message and reaches the end.
    page.scroll.scrollBy(-20);
    page.frame();
    expect(page.scroll.saysNews).toBe(false);
    expect(page.scroll.atEnd).toBe(true);
  });

  it("saves and restores pinnedAtTop and newsNeedsScrollDown across remember() temporary navigation", () => {
    const page = new Page(55)
      .add("start", 4, "system")
      .add("u1", 4, "user")
      .add("a1", 20)
      .add("u2", 4, "user")
      .add("a2", 15)
      .add("u3", 4, "user");
    page.running = 2; // 53 rows <= 55 viewport height
    page.frame();

    // Wheel up while chat still fits -> sets pinnedAtTop = true.
    page.scroll.scrollBy(3);
    page.frame();

    // Temporary navigation (e.g., /find or scroll-speed preview) jumps to end, then restores.
    const restorePinned = page.scroll.remember();
    page.scroll.toEnd();
    page.frame();
    restorePinned();

    // Overflowing answer now lands: restored pinnedAtTop must pin at top and show New message.
    page.running = 0;
    page.add("a3", 16).frame();
    expect(page.scroll.isUp).toBe(true);
    expect(page.scroll.saysNews).toBe(true);
    expect(page.firstRow()).toBe("start:0");

    // Another temporary navigation jumps away (clearing newsNeedsScrollDown), then restores.
    const restoreNews = page.scroll.remember();
    page.scroll.toEnd();
    page.frame();
    expect(page.scroll.saysNews).toBe(false);
    restoreNews();
    page.frame();

    // Both scroll position and New message indicator survive restore even though top of a3 is in view.
    expect(page.scroll.isUp).toBe(true);
    expect(page.scroll.saysNews).toBe(true);
    expect(page.firstRow()).toBe("start:0");

    // Explicitly scrolling down still clears New message as expected.
    page.scroll.scrollBy(-20);
    page.frame();
    expect(page.scroll.saysNews).toBe(false);
    expect(page.scroll.atEnd).toBe(true);
  });
});

describe("estimateMessageLines", () => {
  it("a tool card with output costs more than a short text", () => {
    const tool: TuiMessage = { id: "t", role: "tool", text: "", tool: { name: "shell", state: "ok", output: "a\nb\nc\nd" } as TuiMessage["tool"] & object };
    expect(estimateMessageLines(tool)).toBeGreaterThan(estimateMessageLines(msg("x", "user", "hi")));
  });
  it("counts wrapped rows in a narrow window", () => {
    expect(estimateMessageLines(msg("x", "user", "word ".repeat(40)), 40)).toBeGreaterThan(estimateMessageLines(msg("x", "user", "word ".repeat(40)), 200));
  });
});
