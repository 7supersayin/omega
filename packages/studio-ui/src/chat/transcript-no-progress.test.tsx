/** A reply whose agent was stopped says why and what to do next, beside whatever text it left. */
import type { StudioChatMessage } from "@omega/studio-protocol/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Transcript } from "./Transcript.js";

const none = () => undefined;
const html = (extra: object): string => {
  const reply = {
    role: "agent",
    turn: "t1",
    runId: "run_1",
    status: "succeeded",
    toolCalls: [],
    error: null,
  };
  return renderToStaticMarkup(
    <Transcript
      navigation={[]}
      title="Watcher"
      loading={false}
      showTools={false}
      actions={false}
      onChoose={none}
      onEdit={none}
      onRetry={none}
      messages={[{ ...reply, text: "Looking.", ...extra } as unknown as StudioChatMessage]}
    />,
  );
};

it("marks a stopped reply, also one without a text", () => {
  for (const text of ["Looking.", ""]) {
    const shown = html({ text, noProgress: "The run was stopped before it finished." });
    expect(shown).toContain('data-testid="chat-no-progress"');
    expect(shown).toContain(
      "The run was stopped before it finished. Send “continue” to let it go on",
    );
  }
  expect(html({})).not.toContain("chat-no-progress");
});
