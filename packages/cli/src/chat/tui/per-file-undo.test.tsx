import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginReply, noteFilesThatCome } from "../edit-history-recorder.js";
import { fileUndoState, listUndoFiles, stepSingleFile } from "../edit-history-step.js";
import type { ChatEditDelta, ChatEditReply } from "../types.js";
import { planUndo } from "../undo-plan.js";
import { UndoQuestion } from "./components/UndoQuestion.js";
import { CONSENT_SHORTCUT_ARM_MS } from "./consent-gesture.js";
import { resolveTuiSlash } from "./slash.js";
import { defaultTuiTheme } from "./theme.js";
import { TYPING_PAUSE_MS } from "./typing-pause.js";

const DOWN = "\u001b[B";
const ENTER = "\r";
const ESC = "\u001b";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let root: string;
let undoStack: ChatEditDelta[];
let redoStack: ChatEditDelta[];
let reply: ChatEditReply;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-per-file-undo-"));
  undoStack = [];
  redoStack = [];
  reply = beginReply(1, "update physics and vehicles");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function setupSwarmBatch(): void {
  writeFileSync(path.join(root, "physics.js"), "export const gravity = 9.8;\n");
  writeFileSync(path.join(root, "vehicles.js"), "export const topSpeed = 120;\n");
  const done = noteFilesThatCome({ undoStack, redoStack, reply: () => reply }, root, [
    "physics.js",
    "vehicles.js",
    "police.js",
  ]);
  writeFileSync(path.join(root, "physics.js"), "export const gravity = 12.5;\nexport const drag = 0.02;\n");
  writeFileSync(path.join(root, "vehicles.js"), "export const topSpeed = 240;\n");
  writeFileSync(path.join(root, "police.js"), "export const patrol = true;\n");
  done();
}

describe("per-file /undo across multi-file turns and writing teams", () => {
  it("parses `/undo <file>` and `/undo --force <file>` while keeping invalid flags rejected", () => {
    expect(resolveTuiSlash("/undo src/cart.js")).toEqual({ kind: "undo", file: "src/cart.js" });
    expect(resolveTuiSlash("/undo --force src/cart.js")).toEqual({
      kind: "undo",
      force: true,
      file: "src/cart.js",
    });
    expect(resolveTuiSlash("/undo --bogus").kind).toBe("usage");
  });

  it("lists every changed file with counts & diff preview, and undoes/redoes one file while keeping others intact", () => {
    setupSwarmBatch();
    const history = { undoStack, redoStack };
    const listed = listUndoFiles(history, root);
    expect(listed.map((f) => f.path)).toEqual(["police.js", "vehicles.js", "physics.js"]);
    const physicsItem = listed.find((f) => f.path === "physics.js")!;
    expect(physicsItem.kind).toBe("changed");
    expect(physicsItem.added).toBe(2);
    expect(physicsItem.removed).toBe(1);
    expect(physicsItem.diff).toContain("-export const gravity = 9.8;");
    expect(physicsItem.diff).toContain("+export const gravity = 12.5;");

    const policeItem = listed.find((f) => f.path === "police.js")!;
    expect(policeItem.kind).toBe("new");

    // Undo ONLY vehicles.js: physics.js and police.js remain intact on disk and on undoStack!
    const step = stepSingleFile("undo", history, root, "vehicles.js");
    expect(step?.written).toEqual(["vehicles.js"]);
    expect(readFileSync(path.join(root, "vehicles.js"), "utf8")).toBe("export const topSpeed = 120;\n");
    expect(readFileSync(path.join(root, "physics.js"), "utf8")).toContain("gravity = 12.5");
    expect(existsSync(path.join(root, "police.js"))).toBe(true);
    expect(fileUndoState(history, root, "vehicles.js")).toBe("redo");
    expect(fileUndoState(history, root, "physics.js")).toBe("undo");
    expect(listUndoFiles(history, root).map((f) => f.path)).toEqual(["police.js", "physics.js"]);

    // Bring vehicles.js back cleanly via single-file redo.
    const redone = stepSingleFile("redo", history, root, "vehicles.js");
    expect(redone?.written).toEqual(["vehicles.js"]);
    expect(readFileSync(path.join(root, "vehicles.js"), "utf8")).toBe("export const topSpeed = 240;\n");
    expect(fileUndoState(history, root, "vehicles.js")).toBe("undo");

    // Undo newly created police.js -> file removed, others untouched!
    const removedNew = stepSingleFile("undo", history, root, "police.js");
    expect(removedNew?.removed).toEqual(["police.js"]);
    expect(existsSync(path.join(root, "police.js"))).toBe(false);
    expect(readFileSync(path.join(root, "physics.js"), "utf8")).toContain("gravity = 12.5");
  });

  it("lets the user inspect diffs and undo/redo a single file in UndoQuestion with Up/Down/Enter/Esc", async () => {
    setupSwarmBatch();
    const history = { undoStack, redoStack };
    const plan = planUndo(history, { workspaceRoot: root, lastMessage: reply, replies: [reply] })!;
    expect(plan.files).toHaveLength(3);

    const onAnswer = vi.fn();
    const screen = render(
      <UndoQuestion
        theme={defaultTuiTheme}
        plan={plan}
        columns={100}
        rows={28}
        onAnswer={onAnswer}
        onStrayInput={() => {}}
        draft={() => ""}
        onUndoFile={(filePath, force) => {
          const step = stepSingleFile("undo", history, root, filePath, force);
          if (step && step.written.length + step.removed.length > 0) {
            return { ok: true, note: `undid ${filePath}` };
          }
          return { ok: false, ...(step?.left.some((l) => l.force) ? { needsForce: true } : {}), note: "blocked" };
        }}
        onRedoFile={(filePath) => {
          const step = stepSingleFile("redo", history, root, filePath);
          return { ok: (step?.written.length ?? 0) + (step?.removed.length ?? 0) > 0, note: `redid ${filePath}` };
        }}
      />,
    );
    const frame = () => screen.lastFrame() ?? "";
    expect(frame()).toContain("Choose specific files (3)");

    // Wait for consent arrival gate, then Down -> No, Down -> Choose specific files, Enter!
    await pause(CONSENT_SHORTCUT_ARM_MS + TYPING_PAUSE_MS + 100);
    screen.stdin.write(DOWN);
    await vi.waitFor(() => expect(frame()).toContain("❯ No"));
    screen.stdin.write(DOWN);
    await vi.waitFor(() => expect(frame()).toContain("❯ Choose specific files (3)"));
    screen.stdin.write(ENTER);

    // Now inside per-file picker with live diff preview!
    await vi.waitFor(() => expect(frame()).toContain("Undo changes — choose a file"));
    expect(frame()).toContain("police.js");
    expect(frame()).toContain("export const patrol = true;");

    // Move Down to vehicles.js -> live diff updates to vehicles.js!
    screen.stdin.write(DOWN);
    await vi.waitFor(() => expect(frame()).toContain("export const topSpeed = 240;"));

    // Press Enter -> undoes ONLY vehicles.js!
    screen.stdin.write(ENTER);
    await vi.waitFor(() => expect(frame()).toContain("Undone vehicles.js"));
    expect(readFileSync(path.join(root, "vehicles.js"), "utf8")).toBe("export const topSpeed = 120;\n");
    expect(readFileSync(path.join(root, "physics.js"), "utf8")).toContain("gravity = 12.5");
    expect(existsSync(path.join(root, "police.js"))).toBe(true);

    // Press Esc -> finishes cleanly reporting only vehicles.js was undone!
    screen.stdin.write(ESC);
    await vi.waitFor(() => expect(onAnswer).toHaveBeenCalledWith("picked", ["vehicles.js"]));
    screen.unmount();
  }, 15_000);
});
