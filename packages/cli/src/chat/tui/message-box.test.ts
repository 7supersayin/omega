import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { messageBoxAtBottom } from "./message-box.js";
import { sanitizeTuiPreferences } from "./preferences.js";
import { resolveTuiSlash } from "./slash.js";

const terminal = { isTTY: true, rows: 40 };
const saved = { messageBox: "bottom" };
const env = { TERM: "xterm-256color" };
/** How a chat opens where nobody has chosen anything. */
const opens = (
  more: NodeJS.ProcessEnv = {},
  args: readonly string[] = [],
  platform: NodeJS.Platform = "darwin",
): boolean => messageBoxAtBottom(args, undefined, terminal, { ...env, ...more }, platform);

describe("messageBoxAtBottom", () => {
  it("is what /message-box saved", () => {
    expect(sanitizeTuiPreferences({ messageBox: "bottom" })).toEqual({ messageBox: "bottom" });
    expect(sanitizeTuiPreferences({ messageBox: "top" })).toEqual({});
    expect(
      ["", " on", " off", " status"].map((word) => resolveTuiSlash(`/message-box${word}`)),
    ).toEqual(["toggle", "on", "off", "status"].map((mode) => ({ kind: "messageBox", mode })));
  });
  it("opens at the bottom when that was chosen, for one start or for all", () => {
    expect(messageBoxAtBottom([], saved, terminal, {})).toBe(true);
    expect(messageBoxAtBottom(["--fullscreen"], undefined, terminal, {})).toBe(true);
  });
  it("opens at the bottom when nothing was chosen, and lets the terminal scroll when that was", () => {
    for (const choice of [undefined, {}, { messageBox: true }])
      expect(messageBoxAtBottom([], choice, terminal, env, "darwin")).toBe(true);
    expect(messageBoxAtBottom([], { messageBox: "end" }, terminal, env, "darwin")).toBe(false);
  });
  it("does what the last flag of this start says, whatever was saved", () => {
    expect(messageBoxAtBottom(["--no-fullscreen"], saved, terminal, env)).toBe(false);
    expect(messageBoxAtBottom(["--fullscreen"], { messageBox: "end" }, terminal, env)).toBe(true);
    expect(opens({}, ["--fullscreen", "--no-fullscreen"])).toBe(false);
    expect(opens({}, ["--no-fullscreen", "--fullscreen"])).toBe(true);
  });
  it("lets the terminal scroll where it is not known to work, unless a person has chosen it", () => {
    for (const TERM of ["linux", "vt100", "vt220", "ansi", "eterm-color", undefined])
      expect(opens({ TERM }), String(TERM)).toBe(false);
    for (const more of [{ CI: "true" }, { INSIDE_EMACS: "29.1,vterm" }])
      expect(opens(more), JSON.stringify(more)).toBe(false);
    expect(opens({ CI: "false" })).toBe(true);
    expect(opens({}, ["--plain"])).toBe(false);
    expect(opens({}, [], "win32")).toBe(false);
    expect(messageBoxAtBottom([], saved, terminal, { INSIDE_EMACS: "29.1,vterm" }, "win32")).toBe(
      true,
    );
  });
  it.skipIf(process.platform === "win32")(
    "lets iTerm2 scroll where it draws the windows of tmux itself",
    () => {
      const folder = mkdtempSync(path.join(tmpdir(), "omega-tmux-"));
      const answers = (text: string): boolean => {
        writeFileSync(path.join(folder, "tmux"), `#!/bin/sh\n${text}\n`);
        chmodSync(path.join(folder, "tmux"), 0o755);
        return opens({
          TMUX: "/tmp/tmux-1/default,1,0",
          PATH: `${folder}:${process.env["PATH"] ?? ""}`,
        });
      };
      try {
        expect(answers("echo 1")).toBe(false);
        expect(answers("echo 0")).toBe(true);
        expect(answers("exit 1")).toBe(true);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  );
  it("opens as always where it cannot work, or where a reader follows what is printed", () => {
    expect(messageBoxAtBottom([], saved, { rows: 40 }, {})).toBe(false);
    expect(messageBoxAtBottom([], saved, terminal, { TERM: "dumb" })).toBe(false);
    expect(messageBoxAtBottom([], saved, terminal, { CI: "true" })).toBe(false);
    expect(messageBoxAtBottom([], saved, { isTTY: true, rows: 9 }, {})).toBe(false);
    expect(
      messageBoxAtBottom(
        [],
        { ...saved, motion: "off", theme: "plain", skin: "mono" },
        terminal,
        {},
      ),
    ).toBe(false);
  });
});
