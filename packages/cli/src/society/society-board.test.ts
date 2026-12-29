import { describe, expect, it } from "vitest";
import { createSocietyBoard, type SocietyBoardMessage, TO_ALL } from "./society-board.js";

const texts = (messages: readonly SocietyBoardMessage[]): string[] =>
  messages.map(({ from, text }) => `${from}: ${text}`);

describe("messages between the agents of a swarm", () => {
  it("reach one part or all of them, each once, in their order", () => {
    const seen: SocietyBoardMessage[] = [];
    const board = createSocietyBoard({
      parts: ["a", "b", "c"],
      onMessage: (one) => seen.push(one),
      clock: () => 7,
    });
    board.send("a", "b", "for b");
    board.send("a", TO_ALL, " for all ");
    expect(texts(board.read("b").messages)).toEqual(["a: for b", "a: for all"]);
    expect(texts(board.read("c").messages)).toEqual(["a: for all"]);
    expect(board.read("a").messages).toEqual([]);
    expect(board.read("b").messages).toEqual([]);
    expect(seen).toEqual(board.messages());
    expect(seen[0]).toEqual({ from: "a", to: "b", text: "for b", at: 7 });
  });

  it("wait for a part that has not begun, and for one that joins later", () => {
    const board = createSocietyBoard({ parts: ["a", "b"] });
    board.send("a", TO_ALL, "the contract");
    expect(() => board.send("a", "late", "hello")).toThrow(
      'There is no part "late". The others: b.',
    );
    board.addParts(["late"]);
    board.send("a", "late", "hello");
    expect(texts(board.read("late").messages)).toEqual(["a: the contract", "a: hello"]);
  });

  it("are announced once, by a line of Omega without their text", () => {
    const board = createSocietyBoard({ parts: ["a", "b"] });
    expect(board.newsFor("b")).toEqual([]);
    board.send("a", "b", "secret plan");
    board.send("a", "b", "second");
    const [line, ...none] = board.newsFor("b");
    expect(none).toEqual([]);
    expect(line).toMatchObject({ role: "user", metadata: { omegaSyntheticTurn: "steering" } });
    expect(line!.content).toContain("2 new messages");
    expect(line!.content).not.toContain("secret plan");
    expect(board.newsFor("b")).toEqual([]);
    expect(board.read("b").messages).toHaveLength(2);
    board.send("a", "b", "third");
    board.read("b");
    expect(board.newsFor("b")).toEqual([]);
  });

  it("are not endless: neither one message, nor those of one agent, nor what is read at once", () => {
    const board = createSocietyBoard({ parts: ["a", "b", "c"] });
    expect(() => board.send("a", "b", "x".repeat(2_001))).toThrow("up to 2000 characters");
    expect(() => board.send("a", "b", "  ")).toThrow("empty");
    expect(() => board.send("a", "a", "me")).toThrow("reaches nobody");
    for (let nth = 0; nth < 20; nth += 1) {
      board.send("a", "b", `a${nth}`);
      board.send("c", "b", `c${nth}`);
    }
    expect(() => board.send("a", "b", "one more")).toThrow("no more go out");
    const first = board.read("b");
    expect([first.messages.length, first.left]).toEqual([20, 20]);
    expect([board.read("b").messages.length, board.read("b").left]).toEqual([20, 0]);
  });

  it("are sent and read with two tools, and say that another agent has written them", async () => {
    const board = createSocietyBoard({ parts: ["a", "b"] });
    const [send] = board.toolsFor("a");
    const [, read] = board.toolsFor("b");
    expect(await send!.execute({ to: "b", message: "hi" }, {} as never)).toEqual({
      ok: true,
      to: "b",
    });
    await expect(send!.execute({ to: "nobody", message: "hi" }, {} as never)).rejects.toThrow(
      "There is no part",
    );
    expect(await read!.execute({}, {} as never)).toMatchObject({
      messages: [{ from: "a", to: "b", text: "hi" }],
      note: expect.stringContaining("not from the user"),
    });
  });

  it("tell those at work once of an agent that joins, and never the one that joins or begins later", () => {
    const board = createSocietyBoard({ parts: ["a", "b"] });
    board.noteFor("a");
    board.addParts(["late", "later"], true);
    expect(board.noteFor("late")).toContain("The others: a, b, later.");
    const [line, ...none] = board.newsFor("a");
    expect(none).toEqual([]);
    expect(line).toMatchObject({ role: "user", metadata: { omegaSyntheticTurn: "steering" } });
    expect(line!.content).toContain("2 more agents work with you now: late, later.");
    expect(board.newsFor("a")).toEqual([]);
    expect(board.newsFor("late")).toEqual([]);
    // Who begins after them has read their names.
    board.noteFor("b");
    expect(board.newsFor("b")).toEqual([]);
    board.send("late", "a", "hi");
    board.addParts(["last"], true);
    expect(board.newsFor("a").map(({ content }) => content)).toEqual([
      expect.stringContaining("One more agent works with you now: last."),
      expect.stringContaining("A new message"),
    ]);
  });

  it("say so when the one they are for has ended", () => {
    const over = new Set(["b"]);
    const board = createSocietyBoard({ parts: ["a", "b", "c"], isOver: (id) => over.has(id) });
    expect(() => board.send("a", "b", "hi")).toThrow('Part "b" has ended and reads no more');
    board.send("a", TO_ALL, "hi");
    expect(texts(board.read("c").messages)).toEqual(["a: hi"]);
  });

  it("do not stop an agent when the screen fails", () => {
    const board = createSocietyBoard({
      parts: ["a", "b"],
      onMessage: () => {
        throw new Error("screen");
      },
    });
    board.send("a", "b", "hi");
    expect(board.read("b").messages).toHaveLength(1);
  });
});
