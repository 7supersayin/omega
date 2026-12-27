import { describe, expect, it } from "vitest";
import { previewToolResult } from "./tool-output-preview.js";
import { stepEnd } from "./step-words.js";
import { formatTuiToolNotRun, whyToolDidNotRun } from "./turn-error-copy.js";

const OUTPUT_LIMIT_ERRORS = [
  "not run: the provider stopped this turn at its output limit (max_tokens), so its tool calls may be cut short; send them again, fewer or smaller",
  "not run: the provider stopped this turn at its output limit (length), so its tool calls may be cut short; send them again, fewer or smaller",
  "not run: the provider stopped this turn at its output limit (MAX_TOKENS), so its tool calls may be cut short; send them again, fewer or smaller",
] as const;

describe("output-limit not-run tool cards", () => {
  it.each(OUTPUT_LIMIT_ERRORS)("explains the output limit honestly without the connection/config fallback: %s", (error) => {
    const card = formatTuiToolNotRun("shell", error);
    expect(card).toBeDefined();
    expect(card).toContain("The model hit its output limit before finishing this tool call.");
    expect(card).not.toMatch(/couldn't complete|Check the connection|TUI-TOOL-001/u);
    expect(whyToolDidNotRun(card!)).toBe("the model hit its output limit before finishing this tool call");

    const preview = previewToolResult({
      id: "c1",
      name: "shell",
      ok: false,
      content: null,
      error,
      metadata: { runtimeNotRun: "output_limit_stop", providerStopReason: "max_tokens" },
    }).output;
    expect(preview).toBe(card);
    expect(preview).not.toMatch(/couldn't complete|Check the connection|TUI-TOOL-001/u);

    const end = stepEnd(
      {
        id: "c1",
        name: "shell",
        state: "failed",
        output: preview,
      },
      () => undefined,
    );
    expect(end.state).toBe("notRun");
    expect(end.result).toBe("the model hit its output limit before finishing this tool call");
  });

  it("explains a provider-declined turn honestly without blaming the connection", () => {
    const error = "not run: the provider declined this turn";
    const card = formatTuiToolNotRun("shell", error);
    expect(card).toBeDefined();
    expect(card).toContain("Not run: the model declined this turn");
    expect(card).not.toMatch(/couldn't complete|Check the connection|TUI-TOOL-001/u);
    expect(whyToolDidNotRun(card!)).toBe("the model declined this turn");
  });
});
