import { afterEach, describe, expect, it } from "vitest";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import { EditorQuestion } from "./EditorQuestion.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

describe("the question where code opens", () => {
  it("says each key once", () => {
    for (const columns of [120, 80, 40]) {
      const nothing = (): void => {};
      const view = render(
        <EditorQuestion
          theme={defaultTuiTheme}
          columns={columns}
          env={{ PATH: "" }}
          chosen={undefined}
          onChoose={nothing}
          onBack={nothing}
          onText={nothing}
        />,
      );
      const said = (view.lastFrame() ?? "").replace(/\u001b\[[0-9;]*m/gu, "");
      expect(said).toContain("Where should your code open?");
      for (const key of ["Up and Down choose", "Enter chooses", "Esc back"])
        expect(said.split(key).length - 1, `${columns}: ${key}\n${said}`).toBeLessThanOrEqual(1);
      expect(said).toContain("Enter chooses · Esc back");
      cleanup();
    }
  });
});
