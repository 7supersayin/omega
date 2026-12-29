import { describe, expect, it } from "vitest";
import { TAKE_BACK_LEFT_BEHIND } from "../chat/tui/own-ground.js";
import type { TerminalBackgroundIo } from "../chat/tui/terminal-background.js";
import { putWindowRight } from "./window-ground.js";

/**
 * A terminal whose window has this background now, while its settings say `own`; undefined: it only says what it is. `on`: which of the
 * modes that are asked for are on; undefined: it does not know the question.
 */
function terminal(
  colour: string | undefined,
  own = "1e1e/1e1e/1e1e",
  isTTY = true,
  on?: readonly number[],
  lateMs = 0,
) {
  const written: string[] = [];
  let listens: ((chunk: string) => void) | undefined;
  let shown = colour;
  const io: TerminalBackgroundIo = {
    isTTY,
    write: (data) => {
      written.push(data);
      const say = (answer: string): void =>
        void (lateMs === 0 ? listens?.(answer) : setTimeout(() => listens?.(answer), lateMs));
      if (shown !== undefined && data.includes("\x1b]111")) shown = own;
      if (on !== undefined)
        for (const [, mode] of data.matchAll(/\x1b\[\?(\d+)\$p/gu))
          say(`\x1b[?${mode};${on.includes(Number(mode)) ? 1 : 2}$y`);
      if (data.includes("\x1b]11;?"))
        say(`${shown === undefined ? "" : `\x1b]11;rgb:${shown}\x1b\\`}\x1b[?62;c`);
    },
    subscribe: (listener) => {
      listens = listener;
      return () => {
        listens = undefined;
      };
    },
  };
  return { io, written, shown: () => shown };
}

const ENV = { TERM: "xterm-kitty" };

describe("a window that a chat could not give back", () => {
  it("gets its own background again, also in a terminal with 256 colours", async () => {
    for (const [ground, own] of [
      ["1111/1212/1717", undefined],
      ["fbfb/fbfb/fdfd", "ffff/ffff/ffff"],
      ["1212/1212/1212", undefined],
      ["ffff/ffff/ffff", "fdfd/f6f6/e3e3"],
    ]) {
      const { io, written, shown } = terminal(ground, own);
      expect(await putWindowRight(ENV, io), ground).toBe(true);
      expect(written.join("")).toContain(TAKE_BACK_LEFT_BEHIND);
      expect(
        written.at(-1),
        "the terminal does not say which screen it shows, and only a chat with its own screen has the ground",
      ).toContain("\x1b[?1049l");
      expect(shown()).toBe(own ?? "1e1e/1e1e/1e1e");
    }
  });

  it("is heard to the last answer over a slow line: what nobody waits for would stand at the prompt", async () => {
    const { io, written, shown } = terminal("1111/1212/1717", undefined, true, [1049, 1002], 700);
    expect(await putWindowRight(ENV, io)).toBe(true);
    expect(shown()).toBe("1e1e/1e1e/1e1e");
    expect(written.at(-1)).toContain("\x1b[?1049l");
  });

  it("gets its mouse, its keys and its first screen again, also where the chat had no ground", async () => {
    for (const ground of ["1111/1212/1717", "1e1e/1e1e/1e1e", undefined]) {
      const { io, written } = terminal(ground, undefined, true, [1049, 1002, 1006]);
      expect(await putWindowRight(ENV, io), ground).toBe(true);
      for (const order of [
        "\x1b[?1049l",
        "\x1b[?1002l",
        "\x1b[?1000l",
        "\x1b[?1006l",
        "\x1b[<u",
        "\x1b[?2004l",
        "\x1b[?25h",
      ])
        expect(written.at(-1)).toContain(order);
    }
  });

  it("the second screen is not left where the window is on its first one: that would move the cursor over what stands there", async () => {
    const { io, written } = terminal("1111/1212/1717", undefined, true, [1002]);
    expect(await putWindowRight(ENV, io)).toBe(true);
    expect(written.join("")).not.toContain("1049l");
    const inOtherProgram = terminal("1e1e/1e1e/1e1e", undefined, true, [1049]);
    expect(
      await putWindowRight(ENV, inOtherProgram.io),
      "a program with a screen of its own may have started this one",
    ).toBe(false);
  });

  it("nothing is said about a window that has its own background: white and nearly black are the colours of many", async () => {
    for (const ground of ["1e1e/1e1e/1e1e", "ffff/ffff/ffff", "1212/1212/1212", undefined]) {
      const { io, shown } = terminal(ground, ground);
      expect(await putWindowRight(ENV, io), ground).toBe(false);
      expect(shown()).toBe(ground);
    }
  });

  it("is not asked where nobody sees it, and where the question could be printed", async () => {
    for (const [env, isTTY] of [
      [ENV, false],
      [{ TERM: "linux" }, true],
      [{ TERM: "dumb" }, true],
      [{ ...ENV, NO_COLOR: "1" }, true],
      [{ ...ENV, STY: "1.shop" }, true], // GNU screen: the closing answer comes before the colour, which the shell would get
    ] as const) {
      const { io, written } = terminal("1111/1212/1717", undefined, isTTY);
      expect(await putWindowRight(env, io)).toBe(false);
      expect(written).toEqual([]);
    }
  });
});
