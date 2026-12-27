/** A message that came back stands in the box like marked text (map trouble, row 2). */
import { useState } from "react";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { messageBoxText } from "../message-box.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import { mayBeKey } from "../open-field.js";
import { Composer } from "./Composer.js";

const MESSAGE = "why is the cart slow?";
const LEFT = "\u001b[D";
const BACKSPACE = "\u007f";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function box() {
  const sent = vi.fn();
  const replaced = vi.fn();
  function Harness() {
    const [value, setValue] = useState(MESSAGE);
    const [isBack, setIsBack] = useState(true);
    return (
      <Composer
        theme={defaultTuiTheme}
        value={value}
        onChange={setValue}
        onSubmit={(text) => sent(text)}
        history={[]}
        columns={80}
        {...(isBack
          ? {
              messageDraft: MESSAGE,
              messageDraftNote: "not sent",
              onMessageDraftReplaced: () => {
                replaced();
                setIsBack(false);
              },
              onMessageDraftEdited: () => setIsBack(false),
            }
          : {})}
      />
    );
  }
  const view = render(<Harness />);
  const text = () => messageBoxText(view.lastFrame() ?? "");
  return { ...view, sent, replaced, text };
}

describe("a message that came back", () => {
  it.each([
    ["typed", "please look at the cart"],
    ["pasted", "\u001b[200~please look at the cart\u001b[201~"],
  ])("gives its place to what is %s, and nothing is glued to it", async (_how, input) => {
    const { stdin, text, replaced } = box();
    await pause(50);
    stdin.write(input);
    await vi.waitFor(() => expect(text()).toContain("please look at the cart"));
    expect(text()).not.toContain(MESSAGE);
    expect(replaced).toHaveBeenCalledTimes(1);
  });

  it("is a draft like any other after an arrow or Backspace", async () => {
    const { stdin, text, replaced } = box();
    await pause(50);
    stdin.write(BACKSPACE);
    await vi.waitFor(() => expect(text()).not.toContain("slow?"));
    stdin.write(" today?");
    await vi.waitFor(() => expect(text()).toContain("why is the cart slow today?"));
    const other = box();
    await pause(50);
    other.stdin.write(LEFT);
    await pause(50);
    other.stdin.write("!");
    await vi.waitFor(() => expect(other.text()).toContain("why is the cart slow!?"));
    expect(replaced).not.toHaveBeenCalled();
    expect(other.replaced).not.toHaveBeenCalled();
  });

  it("is not sent by the Enter that is still held from the question before, but by the next one", async () => {
    const { stdin, sent } = box();
    await pause(50);
    stdin.write("\r");
    await pause(100);
    expect(sent).not.toHaveBeenCalled();
    await pause(1_200);
    stdin.write("\r");
    await vi.waitFor(() => expect(sent).toHaveBeenCalledWith(MESSAGE));
  });

  it("goes on with the message after a blank", async () => {
    const { stdin, text, replaced } = box();
    await pause(50);
    stdin.write(" ");
    stdin.write("now");
    await vi.waitFor(() => expect(text()).toContain("why is the cart slow? now"));
    expect(replaced).not.toHaveBeenCalled();
  });
});

describe("a key that is pasted beside words", () => {
  const key = ["sk", "ant", "api03", "made0up1".repeat(6)].join("-");
  function draft(start: string, vimEnabled = false) {
    const values: string[] = [];
    function Harness() {
      const [value, setValue] = useState(start);
      return (
        <Composer
          theme={defaultTuiTheme}
          value={value}
          onChange={(next) => {
            values.push(next);
            setValue(next);
          }}
          onSubmit={() => {}}
          history={[]}
          columns={80}
          vimEnabled={vimEnabled}
        />
      );
    }
    return { ...render(<Harness />), last: () => values.at(-1) ?? "" };
  }

  it.each([
    ["behind the words", false, []],
    ["in the middle of a word", false, [LEFT, LEFT]],
    ["in the normal mode of vim", true, ["\u001b"]],
  ] as const)(
    "is seen as a key and leaves the words whole: %s",
    async (_where, vimEnabled, keys) => {
      const { stdin, last } = draft(MESSAGE, vimEnabled);
      await pause(50);
      for (const one of keys) {
        stdin.write(one);
        await pause(120);
      }
      stdin.write(`\u001b[200~${key}\u001b[201~`);
      await vi.waitFor(() => expect(last()).toContain("made0up1"));
      expect(mayBeKey(last())).toBe(true);
      if (last().includes("\n")) expect(last()).toBe(`${MESSAGE}\n${key}`);
    },
  );

  it("leaves other pastes where the cursor is", async () => {
    const { stdin, last } = draft(MESSAGE);
    await pause(50);
    stdin.write("\u001b[200~ And the search?\u001b[201~");
    await vi.waitFor(() => expect(last()).toBe(`${MESSAGE} And the search?`));
  });
});
