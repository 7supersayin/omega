import { describe, expect, it } from "vitest";
import { partsTold } from "./parts-told.js";

describe("what a call says of its parts", () => {
  it("gives the id, the first line and the one file of each part, in the short and in the long form", () => {
    expect(
      partsTold({
        name: "whole shop",
        task: "Look at every part of the shop.\nWrite short.",
        children: [
          {
            id: "part-1",
            goal: "Look at the mail\nIt is done when: a list",
            files: ["src/mail.js"],
          },
          { id: "tax", goal: " Look at the tax ", role: "explore", scope: ["src/tax/rules.ts"] },
          { id: "prices", goal: "Look at the prices", scope: ["src/price"] },
          { id: "terms", goal: "Compare the terms", scope: ["terms.md", "returns.md"] },
          { goal: "Nobody could tell who has it" },
          "nothing",
        ],
      }),
    ).toEqual({
      job: "whole shop",
      about: "Look at every part of the shop.",
      names: [
        { id: "part-1", name: "Look at the mail", file: "src/mail.js" },
        { id: "tax", name: "Look at the tax", file: "src/tax/rules.ts" },
        { id: "prices", name: "Look at the prices" },
        { id: "terms", name: "Compare the terms" },
      ],
    });
  });

  it("takes a task that was put together from the parts for none", () => {
    const children = ["Look at the mail", "Look at the tax"].map((goal, at) => ({
      id: `part-${at + 1}`,
      goal,
    }));
    expect(partsTold({ task: "Look at the mail; Look at the tax", children })).not.toHaveProperty(
      "about",
    );
    expect(partsTold({ task: "Look at the mail server", children })).toMatchObject({
      about: "Look at the mail server",
    });
  });

  it("says nothing about a call that names none", () => {
    for (const input of [undefined, null, "x", {}, { children: "x" }, { children: [] }])
      expect(partsTold(input)).toEqual({});
  });
});
