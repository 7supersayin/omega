/** On the page of a swarm that works: the way to speak to all of its agents, and to add one. */
import type { Key } from "ink";
import { describe, expect, it } from "vitest";
import { MADE_UP_AT } from "./agent-groups.js";
import { drawJobPage, type PageScreen, pressJobPage } from "./job-page.js";
import { linesOf, pagesOnBoards, screenOf, teamOf, textOf } from "./job-page.test-helper.js";
import { pageAt, pageFor } from "./job-view.js";

const key = (of: Partial<Key>): Key => of as Key;
const [ENTER, DOWN] = [key({ return: true }), key({ downArrow: true })];

const pageOf = (swarmId: string | undefined, more: Partial<PageScreen> = {}): PageScreen => {
  const jobs = {
    ...pagesOnBoards(
      teamOf([
        { name: "Cart", task: "read cart.js" },
        { name: "Tax", task: "read tax.js" },
      ]),
    ),
    swarmId: () => swarmId,
  };
  return screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), "large", {
    now: MADE_UP_AT,
    ...more,
  });
};
const markedOf = (screen: PageScreen): string => {
  const { rows, keys, marked } = drawJobPage(screen);
  const at = [...keys].find(([, one]) => one === marked)?.[0];
  return at === undefined ? "" : textOf(rows[at]!);
};
/** What Enter does on the line with these words. */
const enterOn = (screen: PageScreen, words: string) => {
  let now = screen;
  for (let moves = 0; moves < 12 && !markedOf(now).includes(words); moves += 1)
    now = { ...now, view: pressJobPage(now, "", DOWN).view as PageScreen["view"] };
  expect(markedOf(now)).toContain(words);
  return pressJobPage(now, "", ENTER).effect;
};

describe("the page of a swarm that works", () => {
  it("names the id that one types, and puts the beginning of the line into the message box", () => {
    const page = pageOf("swarm-2");
    expect(linesOf(page).join("\n")).toContain("swarm-2 · ");
    expect(enterOn(page, "Tell all of them something")).toEqual({
      kind: "again",
      text: "/swarm steer swarm-2 ",
    });
    expect(enterOn(page, "Add an agent")).toEqual({ kind: "again", text: "/swarm add swarm-2 " });
  });

  it("offers nothing where nobody could take it", () => {
    for (const page of [pageOf(undefined), pageOf("swarm-2", { takesWords: false })]) {
      const all = linesOf(page).join("\n");
      expect(all).not.toContain("Tell all of them something");
      expect(all).not.toContain("Add an agent");
    }
  });
});
