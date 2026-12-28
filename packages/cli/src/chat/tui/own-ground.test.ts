/** The ground of the look behind the window: only where the terminal has shown that it takes it, and always given back. */
import { afterEach, describe, expect, it } from "vitest";
import { askBackground, groundOffered } from "./background-question.js";
import { answerFor, hearWindow } from "./drawn-colour-depth.js";
import {
  canHaveGround,
  enterScreen,
  forgetGround,
  groundBackAfterCrash,
  groundIsOffered,
  groundWorn,
  leaveScreen,
  lookIsOn,
  wearGround,
} from "./own-ground.js";
import {
  inColoursOf,
  neutralTuiTheme,
  resolveTuiTheme,
  rolesOf,
  setAutoThemeBackground,
  setTuiColourDepth,
  tableOf,
  withGround,
} from "./theme.js";
import { TOKENS } from "./theme-tokens.js";

const INK = TOKENS.page.dark;
const OWN = "#1e1e1e";
const SET = `\x1b]11;${INK}\x1b\\\x1b]12;${TOKENS.accent.dark}\x1b\\`;
const TO_ITS_SETTINGS = "\x1b]111\x1b\\\x1b]112\x1b\\";
const BACK = `\x1b]11;${OWN}\x1b\\\x1b]111\x1b\\\x1b]112\x1b\\`;

afterEach(() => {
  forgetGround();
  setAutoThemeBackground(undefined);
  setTuiColourDepth("truecolor");
});

describe("the screen of the chat", () => {
  it("has the ground from the moment it is there, and gives the terminal its own back before it goes", () => {
    groundIsOffered(OWN);
    expect(wearGround(INK), "not before the chat has the screen").toBe("");
    expect(enterScreen()).toBe(`\x1b[?1049h${SET}`);
    expect(wearGround(INK)).toBe("");
    expect(leaveScreen()).toBe(`${BACK}\x1b[?1049l`);
    // An editor was open: the chat comes back as it was.
    expect(enterScreen()).toBe(`\x1b[?1049h${SET}`);
    expect(groundBackAfterCrash()).toBe(BACK);
  });

  it("the cursor has the accent of the same half", () => {
    groundIsOffered("#ffffff");
    wearGround(TOKENS.page.light);
    expect(enterScreen()).toContain(`\x1b]12;${TOKENS.accent.light}\x1b\\`);
  });

  it("changes it at once with the theme", () => {
    groundIsOffered(OWN);
    enterScreen();
    expect(wearGround(INK)).toBe(SET);
    expect(groundWorn()).toBe(INK);
    expect(wearGround(undefined)).toBe(BACK);
    expect(leaveScreen()).toBe("\x1b[?1049l");
  });

  it("writes nothing about colours to a terminal that has not shown that it can", () => {
    expect([wearGround(undefined), enterScreen(), leaveScreen(), groundBackAfterCrash()]).toEqual([
      "",
      "\x1b[?1049h",
      "\x1b[?1049l",
      "",
    ]);
    expect(canHaveGround()).toBe(false);
  });
});

describe("which chat has it", () => {
  const groundOf = (name: string, isFullscreen = true): string | undefined =>
    withGround(resolveTuiTheme(name), name, isFullscreen).ground;

  it("the full-screen chat in the default look, dark or light by the terminal", () => {
    groundIsOffered(OWN);
    setAutoThemeBackground("dark", OWN);
    expect(["auto", "dark", "color"].map((name) => groundOf(name))).toEqual([INK, INK, INK]);
    expect(
      ["terminal", "tokyo-night", "plain", "light", "forge"].map((name) => groundOf(name)),
    ).toEqual(Array.from({ length: 5 }, () => undefined));
    expect(groundOf("auto", false), "a chat that is printed into the terminal").toBeUndefined();
    setAutoThemeBackground("light", "#ffffff");
    expect([groundOf("auto"), groundOf("light"), groundOf("dark")]).toEqual([
      TOKENS.page.light,
      TOKENS.page.light,
      undefined,
    ]);
  });

  it("its last words stand in the shell in the colours for the terminal's own background", () => {
    for (const [depth, code] of [
      [
        "truecolor",
        (hex: string) =>
          `2;${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(";")}`,
      ],
      ["ansi256", (fixed: string) => `5;${/\d+(?=\))/u.exec(fixed)?.[0]}`],
    ] as const) {
      setTuiColourDepth(depth);
      groundIsOffered(OWN);
      setAutoThemeBackground("dark", OWN);
      const own = resolveTuiTheme("auto");
      const inChat = withGround(own, "auto", true);
      const row = (surface: string): string =>
        `\x1b[38;${surface}m▄▄\x1b[39m\n\x1b[48;${surface}m  const a = 26;28;34m\x1b[49m`;
      const [there, here] = [rolesOf(inChat).surface!, rolesOf(own).surface!];
      expect(there).not.toBe(here);
      expect(inColoursOf(row(code(there)), inChat, own)).toBe(row(code(here)));
      expect(inColoursOf(row(code(there)), inChat, inChat)).toBe(row(code(there)));
    }
  });

  it("no other: a terminal that does not take it, or that draws in sixteen colours", () => {
    setAutoThemeBackground("dark", OWN);
    expect(groundOf("auto")).toBeUndefined();
    groundIsOffered(OWN);
    setTuiColourDepth("ansi16");
    expect(groundOf("auto")).toBeUndefined();
    setTuiColourDepth("ansi256");
    expect(groundOf("auto")).toBe("#121212");
  });
});

/**
 * A terminal that answers as real ones do. `takes`: it really changes its background when it is told to. `answersAtEnd`: it does everything
 * that was written first and answers then, by what it has then.
 */
function terminal({
  takes,
  own = OWN,
  answers = true,
  answersAtEnd = false,
}: {
  readonly takes: boolean;
  readonly own?: string;
  readonly answers?: boolean;
  readonly answersAtEnd?: boolean;
}) {
  let now = own;
  let listener: (chunk: string) => void = () => {};
  const written: string[] = [];
  const say = (text: string): void => listener(text);
  const spec = (hex: string): string =>
    `rgb:${[1, 3, 5].map((at) => hex.slice(at, at + 2).repeat(2)).join("/")}`;
  return {
    written,
    background: () => now,
    io: {
      isTTY: true,
      write: (data: string) => {
        written.push(data);
        const questions: (() => void)[] = [];
        const reply = (answer: () => void): void =>
          void (answersAtEnd ? questions.push(answer) : answer());
        for (const [, set, , reset, da1] of data.matchAll(
          /\x1b\](?:11;(#[0-9a-f]{6}|(\?)))(?:\x07|\x1b\\)|(\x1b\]111\x1b\\)|(\x1b\[c)/gu,
        )) {
          if (reset !== undefined && takes) now = own === INK ? OWN : own;
          else if (da1 !== undefined) reply(() => say("\x1b[?62;22c"));
          else if (set === "?" && answers) reply(() => say(`\x1b]11;${spec(now)}\x1b\\`));
          else if (set?.startsWith("#") === true && takes) now = set;
        }
        for (const answer of questions) answer();
      },
      subscribe: (next: (chunk: string) => void) => {
        listener = next;
        return () => {
          listener = () => {};
        };
      },
    },
  };
}

describe("the trial at the start", () => {
  const ask = (io: Parameters<typeof askBackground>[0]) =>
    askBackground(io, () => 0, { colour: true, widths: false, ground: true });

  it("a terminal that takes another background: it has its own again after the trial, and everything is said", () => {
    const { io, background, written } = terminal({ takes: true });
    const question = ask(io);
    expect([question.answer()?.colour, question.takesGround(), question.isOut()]).toEqual([
      OWN,
      true,
      false,
    ]);
    expect(background()).toBe(OWN);
    expect(written).toHaveLength(2);
  });

  it("one that only says its own is asked once more when the chat has the screen, and gets no ground", () => {
    const { io, written } = terminal({ takes: false });
    const question = ask(io);
    expect([question.answer()?.colour, question.takesGround(), question.isOut()]).toEqual([
      OWN,
      undefined,
      false,
    ]);
    io.write(enterScreen());
    expect([question.takesGround(), question.isOut(), groundBackAfterCrash()]).toEqual([
      false,
      false,
      "",
    ]);
    expect(
      written.at(-1),
      "back to its settings, whatever it did, and no colour is named to it",
    ).toBe(TO_ITS_SETTINGS);
    expect([leaveScreen(), enterScreen()]).toEqual(["\x1b[?1049l", "\x1b[?1049h"]);
  });

  it("one that answers when everything is done has the ground from the first moment of the chat's screen, and only there", () => {
    const { io, background } = terminal({ takes: true, answersAtEnd: true });
    const question = ask(io);
    let told = 0;
    question.onAnswer(() => (told += 1));
    expect([question.takesGround(), background()]).toEqual([undefined, OWN]);
    io.write(enterScreen());
    expect([question.takesGround(), told, background()]).toEqual([true, 1, INK]);
    io.write(wearGround(INK));
    io.write(leaveScreen());
    expect(background()).toBe(OWN);
  });

  it("its answer comes when the chat stands already: the trial begins at once", () => {
    const { io, background } = terminal({ takes: true, answersAtEnd: true });
    enterScreen();
    expect(ask(io).takesGround()).toBe(true);
    expect(background()).toBe(INK);
    io.write(wearGround(undefined));
    expect(background(), "another theme was chosen meanwhile").toBe(OWN);
  });

  it("leaving while it has not said anything yet gives it back all the same", () => {
    ask(terminal({ takes: true, answersAtEnd: true }).io);
    expect(enterScreen()).toContain(`\x1b]11;${INK}\x1b\\`);
    expect(groundBackAfterCrash()).toBe(TO_ITS_SETTINGS);
    expect(leaveScreen()).toBe(`${TO_ITS_SETTINGS}\x1b[?1049l`);
    expect(enterScreen(), "one question is enough").toBe("\x1b[?1049h");
  });

  it("the default look goes by a colour only where the window has taken its ground; a chosen theme goes by it as it always did", () => {
    ask(terminal({ takes: false, own: "#ffffff" }).io);
    expect([answerFor(undefined, () => "truecolor"), answerFor("auto", () => "truecolor")]).toEqual(
      [undefined, undefined],
    );
    expect(answerFor("tokyo-night", () => "truecolor")).toMatchObject({ background: "light" });
    ask(terminal({ takes: true, own: "#ffffff" }).io);
    expect(answerFor("auto", () => "truecolor")).toMatchObject({ background: "light" });
    expect(answerFor("auto", () => "ansi16")).toBeUndefined();
  });

  it("each look goes by its own rule at any time, also when it is chosen in a chat that began with another one", () => {
    const tables = () =>
      ["auto", "terminal", "dark", "light"].map((name) => tableOf(resolveTuiTheme(name)));
    const [dark, light] = [tables()[2], tables()[3]];
    ask(terminal({ takes: false, own: "#ffffff" }).io);
    hearWindow("dark"); // chosen, so it goes by what the window says
    expect(
      groundBackAfterCrash(),
      "after a hard end, before anything was tried on the screen",
    ).toBe("");
    expect(tables()).toEqual([neutralTuiTheme, neutralTuiTheme, dark, light]);
    expect(resolveTuiTheme("dark").muted, "it is drawn for white then").not.toBe(dark?.muted);
    ask(terminal({ takes: true, own: "#ffffff" }).io);
    hearWindow("dark");
    expect(tables()).toEqual([light, light, dark, light]);
  });

  it("the trial that can be seen waits for a look that has a ground in this window, and goes when another one is chosen", () => {
    lookIsOn("light");
    const { io, background, written } = terminal({ takes: true, answersAtEnd: true });
    const question = ask(io);
    io.write(enterScreen());
    expect(
      [background(), written.length, question.takesGround()],
      "a dark window, and the light half was chosen",
    ).toEqual([OWN, 3, undefined]);
    io.write(lookIsOn("auto"));
    expect([question.takesGround(), background()]).toEqual([true, INK]);

    forgetGround();
    ask(terminal({ takes: true, answersAtEnd: true }).io); // the question of its trial is out and stays so
    expect(enterScreen()).toContain(`\x1b]11;${INK}\x1b\\`);
    expect(groundBackAfterCrash()).toBe(TO_ITS_SETTINGS);
    expect(wearGround(undefined), "the chat stands, and its look waits for the answer").toBe("");
    expect(lookIsOn("tokyo-night") + wearGround(undefined)).toBe(TO_ITS_SETTINGS);
  });

  it("whoever guards the screen hears when the way back is another one, and writes nothing about colours to a window that takes none", () => {
    let says: (chunk: string) => void = () => {};
    const io = {
      isTTY: true,
      write: () => {},
      subscribe: (next: (chunk: string) => void) => ((says = next), () => {}),
    };
    enterScreen();
    const backs: string[] = [];
    ask(io).onAnswer(() => backs.push(groundBackAfterCrash()));
    for (let i = 0; i < 3; i += 1) says("\x1b]11;rgb:ffff/ffff/ffff\x1b\\\x1b[?62;22c");
    expect(backs).toEqual(["", TO_ITS_SETTINGS, ""]);
  });

  it("a window that is as white or as dark as the ground itself has to show it with another colour", () => {
    for (const own of ["#ffffff", TOKENS.page.light, "#101116"]) {
      const stubborn = ask(terminal({ takes: false, own }).io);
      enterScreen();
      expect(stubborn.takesGround(), own).not.toBe(true);
      forgetGround();
      expect(ask(terminal({ takes: true, own }).io).takesGround(), own).toBe(true);
      forgetGround();
    }
  });

  it("one that says nothing is not told anything either", () => {
    const { io, written } = terminal({ takes: true, answers: false });
    const question = ask(io);
    expect([question.answer(), question.takesGround()]).toEqual([undefined, undefined]);
    expect(written).toHaveLength(1);
  });

  it("the ground of a chat that was killed is taken back first, and is never taken for the terminal's own", () => {
    const { io, background } = terminal({ takes: true, own: INK });
    const question = ask(io);
    expect([question.answer()?.colour, question.takesGround(), background()]).toEqual([
      OWN,
      true,
      OWN,
    ]);
  });

  it("a white window is asked no more than any other one: white is not taken for a ground that was left behind", () => {
    const { io, written } = terminal({ takes: true, own: "#ffffff" });
    expect(ask(io).answer()?.colour).toBe("#ffffff");
    expect(written).toHaveLength(2);
  });

  it("the same for a start that waits for its answers", async () => {
    const own = { background: "dark", luma: 0.1, colour: OWN } as const;
    expect(await groundOffered(terminal({ takes: true }).io, own)).toBe(OWN);
    const slow = terminal({ takes: true, answersAtEnd: true });
    expect([await groundOffered(slow.io, own), slow.background()]).toEqual([OWN, OWN]);
    expect(await groundOffered(terminal({ takes: false }).io, own)).toBeUndefined();
    expect(await groundOffered(terminal({ takes: true, answers: false }).io, own)).toBeUndefined();
  });
});
