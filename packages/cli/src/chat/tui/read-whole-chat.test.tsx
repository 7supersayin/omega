/** `/history` opens the reader of the whole chat, at a word when one is given. */
import { render } from "ink-testing-library";
import { expect, it, vi } from "vitest";
import { TranscriptPager } from "./components/TranscriptPager.js";
import { resolveTuiSlash } from "./slash.js";
import { defaultTuiTheme } from "./theme.js";
import { buildTranscriptEntries } from "./transcript-source.js";
import type { TuiMessage } from "./types.js";

it("is what /history does, and an option still prints", () => {
  expect(resolveTuiSlash("/history")).toEqual({ kind: "readChat" });
  expect(resolveTuiSlash("/transcript")).toEqual({ kind: "readChat" });
  expect(resolveTuiSlash("/history left out")).toEqual({ kind: "readChat", word: "left out" });
  for (const line of ["/history --json", "/history --all cart", "/history cart --json"])
    expect(resolveTuiSlash(line)).toEqual({ kind: "passthrough", text: line });
});

it("opens at the newest place of the word, and at the end without one", async () => {
  const rows = Array.from({ length: 60 }, (_, index): TuiMessage => {
    const text = index === 5 || index === 11 ? `answer ${index} about the quokka` : `row ${index}`;
    return { id: `m${index}`, role: index % 2 === 0 ? "user" : "assistant", text };
  });
  const source = buildTranscriptEntries(rows, undefined);
  const reader = (word?: string) =>
    render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={false}
        rows={12}
        startsAtEnd
        word={word}
        onClose={() => undefined}
        onToggleRaw={() => undefined}
      />,
    );
  const found = reader("quokka");
  await vi.waitFor(() => expect(found.lastFrame()).toContain("answer 11 about the quokka"));
  expect(found.lastFrame()).toContain("2 of 2");
  expect(reader().lastFrame()).toContain("row 59");
  const without = reader("wombat");
  await vi.waitFor(() => expect(without.lastFrame()).toContain('Nothing found for "wombat".'));
  expect(without.lastFrame()).toContain("row 59");
});
