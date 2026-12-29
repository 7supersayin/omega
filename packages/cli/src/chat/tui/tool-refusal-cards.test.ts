import type { ToolResult } from "@omega/core";
import { describe, expect, it } from "vitest";
import { previewToolResult } from "./tool-output-preview.js";

const card = (name: string, error: string): string =>
  previewToolResult({ id: "c1", name, ok: false, content: null, error } as unknown as ToolResult)
    .output;

const OFFER = "/sandbox-add-read-dir";

/** The command adds a folder that may be read, so it helps only where a read outside the folder was refused. */
describe("the card of a refused tool offers a folder to read", () => {
  it.each([
    ["file_read", "Sandbox path escapes root: ../notes.md"],
    ["file_list", "Sandbox path escapes root through symlink: notes"],
    [
      "file_grep",
      "Sandbox path escapes root: ../docs. Search inside the workspace (omit path to search all of it).",
    ],
  ])("for a read outside the workspace: %s", (name, error) => {
    expect(card(name, error)).toContain(OFFER);
  });

  it.each([
    ["shell", "Sandbox command is denied by policy: rm"],
    ["shell", "Sandbox path escapes root: ../other"],
    ["file_write", "Sandbox path escapes root: ../notes.md"],
    ["file_read", "Sandbox anti-leak policy forbids read of protected path: .env"],
  ])("not for %s: %s", (name, error) => {
    const text = card(name, error);
    expect(text).toContain("[TUI-TOOL-004]");
    expect(text).not.toContain(OFFER);
  });

  it("a refused rm still names /sandbox, which says what may run", () => {
    expect(card("shell", "Sandbox command is denied by policy: rm")).toContain(
      "Type /sandbox to see what this session may read, write and run.",
    );
  });
});
