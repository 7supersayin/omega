import type { ToolDefinition } from "@omega/core";
import { displayText } from "./display-cut.js";
import { maskCaughtErrorText } from "./environment-variable-name.js";

/** Playwright's name for the call that starts a browser, at the front of every error it gives. */
const LAUNCH = "browserType.launch: ";

/**
 * The same browser tools, and a note for as long as the browser does not start. Discovery sees only that a browser is
 * installed; whether it starts is known at its first use. Any browser tool that succeeds has reached a browser.
 */
export function watchBrowserStart(tools: readonly ToolDefinition[]): {
  readonly tools: ToolDefinition[];
  readonly note: () => string | undefined;
} {
  let reason: string | undefined;
  return {
    tools: tools.map((tool) => ({
      ...tool,
      execute: async (input, context) => {
        try {
          const result = await tool.execute(input, context);
          reason = undefined;
          return result;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const at = message.indexOf(LAUNCH);
          if (at >= 0) reason = oneLine(error, message.slice(at + LAUNCH.length));
          throw error;
        }
      },
    })),
    note: () => (reason === undefined ? undefined : `browser: unavailable (${reason})`),
  };
}

/**
 * The text of `error` in one line: Playwright frames some of its reasons in a box of several lines. A browser can print a
 * key, so keys are masked first, as in every other note, while the text is whole.
 */
function oneLine(error: unknown, text: string): string {
  const masked = displayText(maskCaughtErrorText(error, text), {
    keepTab: true,
    keepNewline: true,
  });
  const line = masked.replace(/[\s═╔╗╚╝║=]+/gu, " ").trim();
  return displayText(line, { max: 500, suffix: "..." });
}
