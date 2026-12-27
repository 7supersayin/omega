import { Text } from "ink";
import { useEffect, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { laterScreen } from "./later-screen.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);
const Card = ({ words }: { readonly words: string }) => <Text>{`card ${words}`}</Text>;

it("is there in its first frame once its code was loaded, and not a frame later", async () => {
  const later = laterScreen(async () => Card);
  await later.load();
  const { frames } = render(<later.Screen words="one" />);
  expect(frames[0]).toContain("card one");
});

it("comes by itself when nobody loaded it, and is loaded once", async () => {
  const load = vi.fn(async () => Card);
  const later = laterScreen(load);
  const { lastFrame } = render(<later.Screen words="two" />);
  await vi.waitFor(() => expect(lastFrame()).toContain("card two"));
  await later.load();
  expect(load).toHaveBeenCalledOnce();
});

it("loads again as it opens when the first time failed", async () => {
  const load = vi.fn(async () => Card);
  load.mockRejectedValueOnce(new Error("no"));
  const later = laterScreen(load);
  await later.load();
  const { lastFrame } = render(<later.Screen words="three" />);
  await vi.waitFor(() => expect(lastFrame()).toContain("card three"));
});

it.each([
  ["before", false],
  ["after", true],
])(
  "keeps what was typed when it opened %s its code had come, and begins once",
  async (_when, isThere) => {
    let begun = 0;
    let type: (text: string) => void = () => {};
    const Field = ({ words }: { readonly words: string }) => {
      const [text, setText] = useState("");
      type = setText;
      useEffect(() => {
        begun += 1;
      }, []);
      return <Text>{`${words} [${text}]`}</Text>;
    };
    const later = laterScreen(async () => Field);
    if (isThere) await later.load();
    const { lastFrame, rerender } = render(<later.Screen words="one" />);
    await vi.waitFor(() => expect(lastFrame()).toContain("one []"));
    type("my-key");
    await vi.waitFor(() => expect(lastFrame()).toContain("one [my-key]"));
    rerender(<later.Screen words="two" />);
    await vi.waitFor(() => expect(lastFrame()).toContain("two [my-key]"));
    expect(begun).toBe(1);
  },
);
