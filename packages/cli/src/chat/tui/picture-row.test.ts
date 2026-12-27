import { describe, expect, it } from "vitest";
import { cellWidth } from "../cell-width.js";
import { pictureRow } from "./picture-row.js";
import { placeRow } from "./pictures-here.js";

describe("a picture in one row of words", () => {
  it("says what it shows and where it is", () => {
    expect(pictureRow("Sales last week", "out/sales.png", 80)).toBe(
      "Picture: Sales last week · out/sales.png",
    );
    expect(pictureRow("", "out/sales.png", 80)).toBe("Picture: out/sales.png");
    expect(pictureRow("Before", "out/before.png", 80, "gone")).toBe(
      "There is no file out/before.png.",
    );
  });

  it("is one row in every width, with the start and the end of the file", () => {
    const names: readonly (readonly [string, string])[] = [
      ["word ".repeat(200), "a.png"],
      ["chart", `./start/${"deep/".repeat(200)}total.png`],
      ["図表".repeat(100), `./${"図/".repeat(200)}図.png`],
      ["chart", `data:image/png;base64,${"QUJD".repeat(5_000)}`],
      ["", "x"],
    ];
    for (const [title, file] of names)
      for (const fact of [undefined, "gone"] as const)
        for (let width = 1; width <= 130; width += 1) {
          const row = pictureRow(title, file, width, fact);
          expect(cellWidth(row), `${width}: ${row}`).toBeLessThanOrEqual(width);
          expect(row).not.toBe("");
          expect(row).not.toContain("QUJDQUJD");
        }
    const long = pictureRow("chart", `./start/${"deep/".repeat(200)}total.png`, 60);
    expect(long).toMatch(/^Picture: chart · \.\/start\/.*….*\/total\.png$/u);
  });

  it("shows no sign that nobody sees, that turns the row round or that a picture is drawn over", () => {
    const row = pictureRow("a\u202egnp\n\u200bb", `x\u001b[31m${placeRow(0, 3)}\u2066y.png`, 80);
    expect(row).toBe("Picture: agnp b · xy.png".replace("x", "x"));
    expect(row).not.toMatch(/[\p{Cc}\p{Cf}\p{Co}]/u);
  });
});
