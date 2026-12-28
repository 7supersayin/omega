/** The first screen asks how colours are drawn each time that it is drawn, also when the chat stands in its place already. */
import { Box, Text } from "ink";
import { useEffect, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { drawnColourDepth } from "./drawn-colour-depth.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";

const asked = vi.hoisted(() => ({ times: 0 }));
vi.mock("ink", async (importOriginal) => {
  const ink = await importOriginal<typeof import("ink")>();
  return {
    ...ink,
    renderToString: (...given: Parameters<typeof ink.renderToString>) => {
      asked.times += 1;
      return ink.renderToString(...given);
    },
  };
});

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

it("Ink is asked once, and a screen that is drawn again and again lives on", async () => {
  const depth = drawnColourDepth(); // as at the start, before the first picture
  function Screen() {
    const [count, setCount] = useState(0);
    useEffect(() => {
      const timer = setInterval(() => setCount((now) => now + 1), 5);
      return () => clearInterval(timer);
    }, []);
    return (
      <Box flexDirection="column">
        <Text>{`${drawnColourDepth()} ${count}`}</Text>
        {count % 2 === 0 ? <Text>a line that comes and goes</Text> : null}
      </Box>
    );
  }
  const { lastFrame } = render(<Screen />);
  await vi.waitFor(() =>
    expect(lastFrame()).toMatch(new RegExp(`^${depth} (?:[3-9]\\d|\\d{3})`, "u")),
  );
  expect(asked.times).toBe(1);
});
