// @vitest-environment jsdom
// The first page by its arrows alone: Down and Up go through every row (a question that waits, a chat, an agent), Down
// starts at the first one when nothing has the keys, and the page opens at its top when the first ask box is below it.

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useHomeKeys } from "./useHomeKeys.js";

function Page(): JSX.Element {
  const root = useRef<HTMLElement>(null);
  useHomeKeys(root, true);
  return (
    <main ref={root}>
      <a className="wait-row" href="#/t/1" id="question">
        Mail desk wants to run write_file
      </a>
      <a className="recent-row" href="#/t/2" id="chat">
        Where is order 42?
      </a>
      <article className="agent-card" tabIndex={-1} id="agent">
        <input data-card-primary="" id="box" aria-label="Ask Support" />
      </article>
    </main>
  );
}

let host: HTMLElement, root: Root;
const at = () => document.activeElement?.id || "nothing";
const press = (key: string) =>
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
const show = () => act(() => root.render(<Page />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("goes through every row with Up and Down", () => {
  show();
  expect(at(), "the first ask box has the keys as the page opens").toBe("box");
  press("ArrowUp");
  expect(at()).toBe("chat");
  press("ArrowUp");
  expect(at()).toBe("question");
  press("ArrowUp");
  expect(at(), "the first row stays").toBe("question");
  press("ArrowDown");
  press("ArrowDown");
  expect(at()).toBe("agent");
});

it("starts at the first row with Down when nothing has the keys", () => {
  show();
  act(() => (document.activeElement as HTMLElement).blur());
  expect(at()).toBe("nothing");
  press("ArrowUp");
  expect(at(), "Up is the page's own").toBe("nothing");
  press("ArrowDown");
  expect(at()).toBe("question");
});

it("gives the first row the keys when the first ask box is below the window's edge, and the page does not move", () => {
  const box = (top: number, height: number) => ({
    top,
    bottom: top + height,
    left: 0,
    right: 100,
    width: 100,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.id === "box" ? box(900, 40) : box(0, 700);
  });
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  show();
  expect(at()).toBe("question");
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
});
