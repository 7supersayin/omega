import { afterEach, expect, it } from "vitest";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import { SignInWait } from "./SignInWait.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

const view = {
  id: 1,
  vendor: "openai",
  label: "ChatGPT",
  flow: "browser",
  startedAtMs: 0,
} as const;
const shown = (more: Partial<Parameters<typeof SignInWait>[0]> = {}): readonly string[] =>
  (
    render(
      <SignInWait
        theme={defaultTuiTheme}
        view={view}
        escStops
        columns={100}
        now={() => 12_400}
        {...more}
      />,
    ).lastFrame() ?? ""
  ).split("\n");

it("says whose turn it is, for how long, how to stop it, and what helps without a page", () => {
  expect(shown({ isOpened: true })).toEqual([
    "Your turn: sign in to ChatGPT in the browser · 12s · Esc stops",
    "No page? Down: copy the link, or sign in with a code.",
  ]);
  expect(shown({ isOpened: true, note: "Copied." })[1]).toBe("Copied. Down: more ways.");
  expect(shown({ isOpened: false })[1]).toBe(
    "No browser opened here. Down: copy the link, or sign in with a code.",
  );
});

it("has shorter words in a narrow window", () => {
  expect(shown({ isOpened: false, columns: 60 })).toEqual([
    "Sign in to ChatGPT in the browser · 12s · Esc stops",
    "No page? Down: copy the link, or use a code.",
  ]);
  expect(shown({ isOpened: true, columns: 40 })).toEqual([
    "Sign in to ChatGPT · Esc stops",
    "No page? Press Down.",
  ]);
});

it("says when it tries again by itself while nobody can be reached", () => {
  expect(shown({ isOpened: true, nextTryAt: 16_000 })).toEqual([
    "No connection to ChatGPT · next try in 4s · Esc stops",
  ]);
  expect(shown({ nextTryAt: 12_000 })).toEqual([
    "No connection to ChatGPT · trying again · Esc stops",
  ]);
});

it("offers no link before there is one, and in vim mode the command in the place of Esc", () => {
  expect(shown({ escStops: false })).toEqual([
    "Your turn: sign in to ChatGPT in the browser · 12s · /login cancel stops",
  ]);
});
