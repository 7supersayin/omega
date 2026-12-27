/** After a refused key, what is typed or pasted takes the place of the message that came back; else it is added to it. */
import { useState } from "react";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { messageBoxText } from "../message-box.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import { Composer } from "./Composer.js";

const MESSAGE = "why is the cart slow?";
const LEFT = "\u001b[D";
const BACKSPACE = "\u007f";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function box(isKeyRefused = true) {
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
              ...(isKeyRefused ? { onMessageDraftEdited: () => setIsBack(false) } : {}),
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

  it("keeps the message and adds what is typed, when it came back for another reason", async () => {
    const { stdin, text, replaced } = box(false);
    await pause(50);
    stdin.write(" and the search?");
    await vi.waitFor(() => expect(text()).toContain("why is the cart slow? and the search?"));
    expect(replaced).not.toHaveBeenCalled();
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
