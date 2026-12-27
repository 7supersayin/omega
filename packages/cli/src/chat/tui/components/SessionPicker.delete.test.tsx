// "Delete a chat" in the list of saved chats: arrows, Enter and Esc, a question first, and never the wrong chat.
import { render } from "ink-testing-library";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ChatSessionSummary } from "../../session-controls.js";
import { CONSENT_SHORTCUT_ARM_MS } from "../consent-gesture.js";
import { defaultTuiTheme } from "../theme.js";
import { rowsInFrame } from "./list-frame.test-helper.js";
import { SessionPicker } from "./SessionPicker.js";

const DOWN = "\u001b[B";
const UP = "\u001b[A";
const ENTER = "\r";
const ESC = "\u001b";
/** The question has stood long enough, and a key that comes again was let go in between. */
const READABLE_MS = Math.max(CONSENT_SHORTCUT_ARM_MS, 1_100) + 80;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const chat = (name: string, minute: string, current = false): ChatSessionSummary => ({
  id: `chat-${name}`,
  turns: 2,
  createdAt: `2026-12-26T11:${minute}:00Z`,
  current,
  firstMessage: `about ${name}`,
});
const CHATS = [chat("bread", "50"), chat("cake", "40"), chat("open", "55", true)];

/** The list as the chat has it: a chat that was deleted is no longer in `sessions`. */
function List({
  sessions,
  onDelete,
  ...others
}: {
  readonly sessions: readonly ChatSessionSummary[];
  /** Answers with why it is still there. */
  readonly onDelete: (id: string) => Promise<{ readonly isGone: boolean; readonly why?: string }>;
  readonly onResume: (id: string) => void;
  readonly onCancel: () => void;
}) {
  const [saved, setSaved] = useState(sessions);
  return (
    <SessionPicker
      theme={defaultTuiTheme}
      sessions={saved}
      now={Date.parse("2026-12-26T12:00:00Z")}
      columns={100}
      onDelete={async (id) => {
        const { isGone, why } = await onDelete(id);
        if (isGone) setSaved((all) => all.filter((one) => one.id !== id));
        return why;
      }}
      {...others}
    />
  );
}

function open(sessions: readonly ChatSessionSummary[] = CHATS, why?: string) {
  const [onResume, onCancel] = [vi.fn(), vi.fn()];
  let end: () => void = () => undefined;
  const deleted: string[] = [];
  const onDelete = async (id: string) => {
    deleted.push(id);
    await new Promise<void>((resolve) => {
      end = resolve;
    });
    return why === undefined ? { isGone: true } : { isGone: false, why };
  };
  const screen = render(
    <List sessions={sessions} onDelete={onDelete} onResume={onResume} onCancel={onCancel} />,
  );
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      screen.stdin.write(key);
      await pause(key === ESC ? 80 : 30);
    }
  };
  const lines = () =>
    rowsInFrame(screen.lastFrame())
      .map((line) => line.trim())
      .filter((line) => line !== "");
  return { press, lines, deleted, onResume, onCancel, finish: () => end() };
}
const marked = (lines: readonly string[]): string => lines.find((line) => line.includes("❯")) ?? "";

describe("Delete a chat", () => {
  it("is the last line of the list; behind it the open chat is no row, and Esc leads back", async () => {
    const { press, lines, onCancel } = open();
    expect(lines().at(-2)).toBe("Delete a chat");
    await press(DOWN, DOWN, DOWN, ENTER);
    expect(lines()[0]).toBe("Delete a saved chat");
    expect(lines().join("\n")).toContain("about bread");
    expect(lines().join("\n")).not.toContain("about open");
    expect(lines().join("\n")).not.toContain("Delete a chat");
    await press(ESC);
    expect(lines()[0]).toBe("Open a saved chat");
    expect(onCancel).not.toHaveBeenCalled();
    await press(ESC);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("Up on the first row goes there at once, a held Up does not", async () => {
    const { press, lines } = open();
    await press(UP);
    expect(marked(lines())).toContain("Delete a chat");
    await press(UP, UP, UP, UP, UP); // as fast as a held key
    expect(marked(lines())).toContain("about bread");
    await pause(450);
    await press(UP);
    expect(marked(lines())).toContain("Delete a chat");
  });

  it("asks first with the mark on keeping it, so Enter again deletes nothing", async () => {
    const { press, lines, deleted, onResume } = open();
    await press(UP, ENTER, DOWN, ENTER);
    expect(lines()[0]).toBe('Delete "about cake"?');
    expect(lines().join(" ").replace(/\s+/gu, " ")).toContain(
      "Its messages go. What you asked Omega to remember stays, and so do files. This cannot be undone.",
    );
    expect(lines().slice(-3)).toEqual(["❯ Keep it", "Delete it", expect.stringContaining("Enter")]);
    await pause(READABLE_MS);
    await press(ENTER);
    expect(lines()[0]).toBe("Delete a saved chat");
    await press(ENTER, ESC);
    expect(lines()[0]).toBe("Delete a saved chat");
    expect(deleted).toEqual([]);
    expect(onResume).not.toHaveBeenCalled();
  });

  it("Down and Enter delete that chat and no other: no key does anything until it is gone", async () => {
    const { press, lines, deleted, onResume, finish } = open();
    await press(UP, ENTER, DOWN, ENTER);
    await pause(READABLE_MS);
    await press(DOWN, ENTER);
    expect(deleted).toEqual(["chat-cake"]);
    expect(lines()[1]).toBe('Deleting "about cake"…');
    await press(ENTER, DOWN, ENTER, "1");
    expect(deleted).toEqual(["chat-cake"]);
    finish();
    await pause(60);
    expect(lines().filter((line) => line.includes("about cake"))).toEqual([
      'Deleted "about cake".',
    ]);
    expect(marked(lines())).toContain("about bread");
    await press(DOWN);
    expect(lines().join("\n")).not.toContain("about cake");
    expect(onResume).not.toHaveBeenCalled();
  });

  it("a quick second Enter was not meant for the question", async () => {
    const { press, lines, deleted } = open();
    await press(UP, ENTER, ENTER, DOWN, ENTER);
    expect(deleted).toEqual([]);
    expect(lines().join("\n")).toContain("That was too early");
  });

  it("a search goes on behind the line, and it is gone when nothing found can be deleted", async () => {
    const { press, lines } = open();
    await press("bread", DOWN);
    expect(marked(lines())).toContain("Delete a chat");
    await press(ENTER);
    expect(lines().join("\n")).toContain("about bread");
    expect(lines().join("\n")).not.toContain("about cake");
    await press(ESC, ESC, "open"); // the first one ends the search, as in every list
    expect(lines().join("\n")).toContain("about open");
    expect(lines().join("\n")).not.toContain("Delete a chat");
  });

  it("a chat that could not be deleted is still there, and with the last one the list says so", async () => {
    const kept = open([chat("bread", "50"), chat("open", "55", true)], "Not deleted: busy.");
    await kept.press(UP, ENTER, ENTER);
    await pause(READABLE_MS);
    await kept.press(DOWN, ENTER);
    kept.finish();
    await pause(60);
    expect(marked(kept.lines())).toContain("about bread");
    expect(kept.lines()[1]).toBe("Not deleted: busy.");
    await kept.press(DOWN);
    expect(kept.lines().join("\n")).not.toContain("busy");
    const gone = open([chat("bread", "50"), chat("open", "55", true)]);
    await gone.press(UP, ENTER, ENTER);
    await pause(READABLE_MS);
    await gone.press(DOWN, ENTER);
    gone.finish();
    await pause(60);
    expect(gone.lines().join("\n")).toContain("There are no other saved chats.");
    await gone.press(ENTER, ESC);
    expect(gone.lines()[0]).toBe("Open a saved chat");
    expect(gone.lines().join("\n")).not.toContain("Delete a chat");
  });
});
