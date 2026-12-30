import { homedir } from "node:os";
import path from "node:path";
import { cleanup, render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { insideMargins, marginOf } from "../page.js";
import { defaultTuiTheme } from "../theme.js";
import { ALL_NEWS } from "../whats-new.js";
import { Branding, CHAT_ONLY_LINE, FIRST_TRY, placeName, StartGap } from "./Branding.js";

afterEach(cleanup);

const lines = (element: React.ReactElement): readonly string[] =>
  (render(element).lastFrame() ?? "").split("\n").map((line) => line.trimEnd());

describe("the first line of a chat", () => {
  it("names the folder and the branch, without a frame, a list or a sign", () => {
    expect(lines(<Branding theme={defaultTuiTheme} branch="main" cwd="/work/shop" columns={64} />)).toEqual([
      `${" ".repeat(marginOf(64))}Omega in shop, main`,
    ]);
    expect(lines(<Branding theme={defaultTuiTheme} cwd="/work/shop" columns={64} />)).toEqual([`${" ".repeat(marginOf(64))}Omega in shop`]);
    // A chat on another computer has no folder here.
    expect(lines(<Branding theme={defaultTuiTheme} columns={64} />)).toEqual([`${" ".repeat(marginOf(64))}Omega`]);
    expect(lines(<Branding theme={defaultTuiTheme} name="ACME" cwd="/work/shop" columns={64} />)).toEqual([`${" ".repeat(marginOf(64))}ACME in shop`]);
  });

  it("is one row in a narrow window, and as wide as the page in a wide one", () => {
    const long = `/work/${"long-folder-name-".repeat(12)}`;
    for (const columns of [30, 240]) {
      const [line, ...more] = lines(<Branding theme={defaultTuiTheme} branch="main" cwd={long} columns={columns} />);
      expect(more).toEqual([]);
      expect(line!.length).toBeLessThanOrEqual(marginOf(columns) + insideMargins(columns));
      expect(line).toMatch(columns < 40 ? /^Omega in long-folder-name-.*…$/u : /^ +Omega in long-folder-name-.*…$/u);
    }
  });

  it("says below it what a model that only talks cannot do, and the safety line where it stands above the chat", () => {
    expect(
      lines(<Branding theme={defaultTuiTheme} cwd="/work/shop" chatOnly safety="It asks before it changes anything." columns={80} />),
    ).toEqual(["Omega in shop", CHAT_ONLY_LINE, "It asks before it changes anything."].map((line) => `    ${line}`));
  });

  it("begins every row of a folded line at the same edge, also where the row before was exactly full", () => {
    const safety = "It asks before it edits files and before most commands that change or send something.";
    for (let columns = 30; columns <= 110; columns += 1) {
      const [, ...folded] = lines(<Branding theme={defaultTuiTheme} cwd="/work/shop" safety={safety} columns={columns} />);
      expect(folded.map((row) => row.search(/\S/u)), `${columns} columns`).toEqual(folded.map(() => marginOf(columns)));
      expect(folded.map((row) => row.trim()).join(" ")).toBe(safety);
    }
  });

  it("calls the home folder that, and writes no control character of a name", () => {
    const { posix, win32 } = path;
    expect(placeName("/home/me", "main", "/home/me/", posix)).toBe("your home folder, main");
    expect(placeName("C:\\Users\\me\\shop", undefined, "C:\\Users\\me", win32)).toBe("shop");
    expect(placeName("/", undefined, "/root", posix)).toBe("/");
    expect(placeName("/work/a\u001b[31mb\u202e", "x\u0007", "/root", posix)).toBe("a[31mb, x");
    expect(placeName(undefined, "main")).toBeUndefined();
  });
});

describe("the first line when the star has left", () => {
  it("keeps the version, the folder and the model, and omits bare home folder", () => {
    expect(
      lines(<Branding theme={defaultTuiTheme} branch="main" cwd="/work/shop" version="1.2.3" model="gpt" columns={80} />),
    ).toEqual(["    Omega 1.2.3 in shop, main · gpt"]);
    expect(
      lines(<Branding theme={defaultTuiTheme} cwd={homedir()} version="1.16.0" model="Opus 5.6" columns={80} />),
    ).toEqual(["    Omega 1.16.0 · Opus 5.6"]);
    const narrowStar = lines(
      <Branding
        theme={defaultTuiTheme}
        cwd={homedir()}
        model="Model A"
        picture={{ look: "drawing", show: "stands", phase: "rests", version: "1.16.0", rows: 24, isOwnScreen: true }}
        columns={80}
      />,
    ).join("\n");
    expect(narrowStar).toContain("Model A");
    expect(narrowStar).not.toContain("in Model A");
  });
});

describe("the picture of the start", () => {
  const start = (phase: "moves" | "printed", onRest?: () => void) => (
    <Branding
      theme={defaultTuiTheme}
      cwd="/work/shop"
      columns={120}
      picture={{ look: "drawing", show: "arrives", phase, version: "1.16.0", rows: 40, isOwnScreen: true, ...(onRest === undefined ? {} : { onRest }) }}
    />
  );

  it("gives its rows to the chat: only the version of it stands there, in the first row", () => {
    expect(lines(start("moves"))).toEqual([`${" ".repeat(marginOf(120))}Omega 1.16.0 in shop`]);
  });

  it("says at once that nothing moves, so that nobody waits for the end of a motion", async () => {
    const onRest = vi.fn();
    render(start("printed", onRest));
    await vi.waitFor(() => expect(render(start("moves", onRest)).lastFrame()).toContain("Omega"));
    await vi.waitFor(() => expect(onRest).toHaveBeenCalled());
  });
});

describe("the start, until somebody writes", () => {
  it("keeps the row of the safety line, so that nothing moves when it comes", () => {
    const line = "It asks before it changes anything.";
    const rows = (safety?: string) =>
      lines(<Branding theme={defaultTuiTheme} cwd="/work/shop" columns={64} {...(safety === undefined ? {} : { safety })} />);
    expect(lines(<Branding theme={defaultTuiTheme} cwd="/work/shop" columns={64} safetyComes />)).toHaveLength(rows(line).length);
  });

  it("says below the first lines what is new, and keeps their place too", () => {
    const news = ["You always see what runs and what Omega may do", "Down lists what runs, with a line to stop it"];
    const safety = "It asks before it changes anything.";
    const before = lines(<Branding theme={defaultTuiTheme} cwd="/work/shop" columns={80} news={news} safetyComes />);
    const after = lines(<Branding theme={defaultTuiTheme} cwd="/work/shop" columns={80} news={news} safetyComes safety={safety} />);
    // One row for all of it: the first thing, and where the others stand if there is room for that.
    expect(after).toEqual(["Omega in shop", safety, `New  ${news[0]}`].map((line) => `    ${line}`));
    expect(before).toEqual(after.map((line) => (line === `    ${safety}` ? "" : line)));
    const wide = lines(<Branding theme={defaultTuiTheme} cwd="/work/shop" columns={120} news={news} />);
    expect(wide[1]!.trim()).toBe(`New  ${news[0]} · ${ALL_NEWS}`);
  });

  it("says what to type on the very first start only, in one line", () => {
    expect(lines(<StartGap theme={defaultTuiTheme} isFirst />).filter((line) => line !== "")).toEqual([`    ${FIRST_TRY}`]);
    expect(lines(<StartGap theme={defaultTuiTheme} isFirst={false} />).join("")).toBe("");
  });
});
