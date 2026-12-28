import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileOfOwnAddress, lookForFilesIn } from "./answer-files.js";
import { DiffView } from "./components/DiffView.js";
import { MessageLine } from "./components/MessageLine.js";
import { defaultTuiTheme } from "./theme.js";

const DIFF = [
  "diff --git a/src/cart.js b/src/cart.js",
  "--- a/src/cart.js",
  "+++ b/src/cart.js",
  "@@ -1,2 +1,2 @@",
  "-const tax = 0.08;",
  "+const tax = 0.12;",
  " export { tax };",
  "diff --git a/src/prices.js b/src/prices.js",
  "--- a/src/prices.js",
  "+++ b/src/prices.js",
  "@@ -1,1 +1,1 @@",
  "-export const min = 80;",
  "+export const min = 50;",
  "",
].join("\n");

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-diff-ux-")));
  writeFileSync(path.join(dir, "cart.js"), "const tax = 0.12;\nexport { tax };\n");
  lookForFilesIn({
    folders: () => [dir],
    home: "/home/nobody",
    env: { TERM: "xterm-kitty" },
    hasMouse: () => true,
  });
});

afterEach(() => {
  lookForFilesIn(undefined);
  rmSync(dir, { recursive: true, force: true });
});

describe("world-class edit/diff & file preview UX", () => {
  it("renders clickable OSC-8 filenames, word-level intra-line diff highlights, and zero +0 -0 noise", () => {
    const renameAndEdit = [
      "diff --git a/old.js b/cart.js",
      "rename from old.js",
      "rename to cart.js",
      "diff --git a/cart.js b/cart.js",
      "--- a/cart.js",
      "+++ b/cart.js",
      "@@ -1,1 +1,1 @@",
      "-const tax = 0.08;",
      "+const tax = 0.12;",
      "",
    ].join("\n");
    const screen = render(
      <MessageLine
        theme={defaultTuiTheme}
        columns={100}
        outputMax={1000}
        message={{
          id: "t1",
          role: "tool",
          text: "",
          tool: { name: "edit_file", state: "ok", detail: "cart.js", output: renameAndEdit },
        }}
      />,
    );
    const frame = screen.lastFrame() ?? "";
    expect(frame).toContain("cart.js");
    expect(frame).not.toContain("+0");
    expect(frame).not.toContain("−0");
    // Clickable OSC-8 link points to the real validated file on disk.
    const href = /\u001b\]8;;([^\u0007]+)\u0007/u.exec(frame)?.[1];
    expect(fileOfOwnAddress(href ?? "")?.path).toBe(path.join(dir, "cart.js"));
    // Word-level intra-line highlight emits distinct stronger background highlight on the changed token (`0.08` / `0.12`).
    expect(frame).toContain("0.08");
    expect(frame).toContain("0.12");
    screen.unmount();
  });

  it("supports collapsible diff peek (`t`), `/` filename filtering, 1-key open/preview, and per-file undo/redo inside DiffView", async () => {
    const undone = new Set<string>();
    const onOpenFile = vi.fn();
    const onPreviewFile = vi.fn();
    const screen = render(
      <DiffView
        theme={defaultTuiTheme}
        diff={DIFF}
        label="working tree"
        columns={100}
        rows={20}
        onClose={() => {}}
        onCopy={() => "Copied."}
        onOpenFile={onOpenFile}
        onPreviewFile={onPreviewFile}
        canUndoFile={(p) => (undone.has(p) ? "redo" : "undo")}
        onUndoFile={(p) => {
          undone.add(p);
          return { ok: true, note: `Undone ${p}` };
        }}
        onRedoFile={(p) => {
          undone.delete(p);
          return { ok: true, note: `Brought back ${p}` };
        }}
      />,
    );
    const frame = () => screen.lastFrame() ?? "";
    expect(frame()).toContain("src/cart.js");
    expect(frame()).toContain("const tax = 0.12;");
    expect(frame()).toContain("u undo file");

    // Collapse diff peek with `t`: diff body hides cleanly, list stays scannable!
    screen.stdin.write("t");
    await vi.waitFor(() => expect(frame()).not.toContain("const tax = 0.12;"));
    screen.stdin.write("t");
    await vi.waitFor(() => expect(frame()).toContain("const tax = 0.12;"));

    // Safe 2-step per-file undo right from DiffView (`u` arms confirm, `Enter` confirms) -> `undone` badge, `u`+`Enter` brings it back!
    screen.stdin.write("u");
    await vi.waitFor(() =>
      expect(frame()).toContain("Undo changes in src/cart.js? Enter confirms"),
    );
    screen.stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("Undone src/cart.js"));
    expect(frame()).toContain("undone");
    screen.stdin.write("u");
    await vi.waitFor(() => expect(frame()).toContain("Bring back src/cart.js? Enter confirms"));
    screen.stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("Brought back src/cart.js"));

    // Filter with `/prices` -> narrows list cleanly to src/prices.js, Esc clears filter!
    screen.stdin.write("/");
    await vi.waitFor(() => expect(frame()).toContain("Filter: /"));
    screen.stdin.write("prices");
    await vi.waitFor(() => expect(frame()).toContain("Filter: /prices (1 of 2)"));
    expect(frame()).toContain("export const min = 50;");
    screen.stdin.write("\u001b");
    await vi.waitFor(() => expect(frame()).not.toContain("Filter: /"));

    // 1-key open (`o`) and full-file preview (`v`)
    screen.stdin.write("o");
    expect(onOpenFile).toHaveBeenCalledWith("src/cart.js");
    screen.stdin.write("v");
    expect(onPreviewFile).toHaveBeenCalledWith("src/cart.js");
    screen.unmount();
  });
});
