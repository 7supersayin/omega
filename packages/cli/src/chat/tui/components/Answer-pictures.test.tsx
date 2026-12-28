import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lookForFilesIn } from "../answer-files.js";
import { plainTuiTheme } from "../theme.js";
import { turnIsAtWork } from "../turns-over.js";
import { MessageLine } from "./MessageLine.js";

const PICTURE = "Picture: Sales last week · out/sales.png";
const MISSING = "There is no file out/sales.png.";
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "omega-answer-"));
  mkdirSync(path.join(folder, "out"));
  lookForFilesIn({ folders: () => [folder], home: "/home/nobody" });
});
afterEach(() => {
  turnIsAtWork(false);
  lookForFilesIn(undefined);
  rmSync(folder, { recursive: true, force: true });
});
const make = (): void => writeFileSync(path.join(folder, "out", "sales.png"), "picture");
const answer = () =>
  render(
    <MessageLine
      theme={plainTuiTheme}
      columns={80}
      message={{ id: "1", role: "assistant", text: "![Sales last week](out/sales.png)" }}
    />,
  );

describe("a picture that an answer names before it is made", () => {
  it("is never said to be missing while the turn is at work, nor afterwards when it was made", async () => {
    turnIsAtWork(true);
    const { lastFrame, unmount } = answer();
    expect(lastFrame()).toContain(PICTURE);
    make();
    turnIsAtWork(false);
    await new Promise((next) => setTimeout(next, 50));
    expect(lastFrame()).toContain(PICTURE);
    unmount();
  });

  it("is missing when the turn is over without it, and stands there again when a later turn makes it", async () => {
    turnIsAtWork(true);
    const { lastFrame, unmount } = answer();
    expect(lastFrame()).toContain(PICTURE);
    turnIsAtWork(false);
    await vi.waitFor(() => expect(lastFrame()).toContain(MISSING));
    turnIsAtWork(true);
    await new Promise((next) => setTimeout(next, 50));
    expect(lastFrame()).toContain(MISSING); // the sentence does not flicker
    make();
    turnIsAtWork(false);
    await vi.waitFor(() => expect(lastFrame()).toContain(PICTURE));
    unmount();
  });

  it("of an old chat is looked for at once", () => {
    const { lastFrame, unmount } = answer();
    expect(lastFrame()).toContain(MISSING);
    unmount();
  });
});
