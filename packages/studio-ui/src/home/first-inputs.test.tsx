// @vitest-environment jsdom
// The titles of conversations are read a few at a time, and not for a page that was left.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetFirstInputs, useFirstInputs } from "./first-inputs.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => {
  const reads = new Map<string, { answer: () => void; signal: AbortSignal }>();
  const begun: string[] = [];
  /** The connection as one person's views hold it. */
  const person = () => ({
    call: (ask: (api: unknown) => Promise<unknown>, signal: AbortSignal) =>
      ask({
        getRun: (id: string) =>
          new Promise((done, fail) => {
            begun.push(id);
            const view = { id, steps: [], checkpoints: [], input: `Order ${id}` };
            reads.set(id, { signal, answer: () => done(view) });
            signal.addEventListener("abort", () => fail(new DOMException("", "AbortError")));
          }),
      }),
  });
  return { reads, begun, person, connection: person() };
});
vi.mock("../connection/ConnectionProvider.js", () => ({
  useConnection: () => ({ connection: h.connection, gate: { kind: "ready" } }),
}));
vi.mock("../changes/ProjectProvider.js", () => ({ useProject: () => ({ version: 0 }) }));
vi.mock("./first-input-read.js", () => ({
  firstInputRead: (view: { input: string }) => view.input,
}));

let root: Root;
let host: HTMLDivElement;
const Titles = ({ ids }: { readonly ids: readonly string[] }) => {
  const words = useFirstInputs(ids);
  return <p>{ids.map((id) => words.get(id) ?? "?").join(" ")}</p>;
};
/** The page is drawn, and what follows from that has happened. */
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));
const draw = async (...lists: (readonly string[])[]) => {
  await act(async () => root.render(lists.map((ids, at) => <Titles key={at} ids={ids} />)));
  await settle();
};
const answer = async (id: string) => {
  await act(async () => h.reads.get(id)!.answer());
  await settle();
};

beforeEach(() => {
  forgetFirstInputs();
  h.reads.clear();
  h.begun.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("reads two at a time, and a read that lands breaks off none of the others", async () => {
  await draw(["a", "b", "c", "d"]);
  expect(h.begun).toEqual(["a", "b"]);
  await answer("a");
  expect(host.textContent).toBe("Order a ? ? ?");
  expect(h.reads.get("b")!.signal.aborted).toBe(false);
  expect(h.begun).toEqual(["a", "b", "c"]);
  for (const id of ["b", "c", "d"]) await answer(id);
  expect(host.textContent).toBe("Order a Order b Order c Order d");
  expect(h.begun).toEqual(["a", "b", "c", "d"]);
});

it("breaks off what nothing on the page waits for any more, and reads it when it is shown again", async () => {
  await draw(["a", "b", "c"], ["b"]);
  expect(h.begun).toEqual(["a", "b"]);
  await draw([], ["b"]);
  expect(h.reads.get("a")!.signal.aborted).toBe(true);
  expect(h.reads.get("b")!.signal.aborted).toBe(false);
  expect(h.begun).toEqual(["a", "b"]);
  await draw(["a", "c"], ["b"]);
  expect(h.begun).toEqual(["a", "b", "a"]);
  for (const id of ["b", "a", "c"]) await answer(id);
  expect(host.textContent).toBe("Order a Order cOrder b");
});

it("asks again for a title that was given up while it waited its turn", async () => {
  await draw(["a", "b"], ["c"]);
  await draw(["a", "b"], []);
  await draw(["a", "b"], ["c"]);
  expect(h.begun).toEqual(["a", "b"]);
  for (const id of ["a", "b"]) await answer(id);
  expect(h.begun).toEqual(["a", "b", "c"]);
  await answer("c");
  expect(host.textContent).toBe("Order a Order bOrder c");
});

it("reads a title anew for the person who signs in while it is read for the one before", async () => {
  await draw(["a"]);
  const before = h.reads.get("a")!.signal;
  h.connection = h.person();
  await draw(["a"]);
  expect(before.aborted).toBe(true);
  expect(h.begun).toEqual(["a", "a"]);
  await answer("a");
  expect(host.textContent).toBe("Order a");
});
