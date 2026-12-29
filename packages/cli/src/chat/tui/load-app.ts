type CrashReporter = typeof import("../../telemetry/index.js");
let hasReporter: (loaded: CrashReporter) => void = () => {};
/** What reports a crash of the chat, once it is there. */
export const crashReporter = new Promise<CrashReporter>((resolve) => {
  hasReporter = resolve;
});

/**
 * Loads the full chat app behind the first screen, a part at a time.
 *
 * Loading a module holds the event loop until it and everything it imports is read and compiled, so one import of entry.ts
 * kept the first screen from showing a typed letter for as long as the whole app took. Each part here is a module the app
 * or its session loads anyway, in an order that leaves a similar amount for each; between two parts, typed keys are read and shown.
 * startup-fast-path.test.ts fails when the app no longer needs one of these files. The order comes from measured times.
 */
export const CHAT_APP_PARTS: readonly (readonly [file: string, load: () => Promise<unknown>])[] = [
  ["chat/tui/app-parts/memory.ts", () => import("./app-parts/memory.js")],
  ["chat/tui/app-parts/core-deliverables.ts", () => import("./app-parts/core-deliverables.js")],
  ["chat/tui/app-parts/core-workflow.ts", () => import("./app-parts/core-workflow.js")],
  ["chat/tui/app-parts/core-managed-agents.ts", () => import("./app-parts/core-managed-agents.js")],
  ["chat/tui/app-parts/core-sdk.ts", () => import("./app-parts/core-sdk.js")],
  ["chat/tui/app-parts/core.ts", () => import("./app-parts/core.js")],
  ["telemetry/index.ts", async () => hasReporter(await import("../../telemetry/index.js"))],
  ["chat/turn-output.ts", () => import("../turn-output.js")],
  ["chat/tui/tui-surface-binding.ts", () => import("./tui-surface-binding.js")],
  ["chat/slash-command-runtime.ts", () => import("../slash-command-runtime.js")],
  ["chat/cd-surface.ts", () => import("../cd-surface.js")],
  ["chat-command.ts", () => import("../../chat-command.js")],
  ["chat/tui/App.tsx", () => import("./App.js")],
];

/** One turn of the event loop in which waiting input is read and drawn. */
export const inputTurn = (): Promise<void> =>
  new Promise((resolve) => setTimeout(() => setImmediate(resolve), 0));

/** Loads the parts one after another, with a turn for input after each. A part that fails stops it. */
export async function loadInParts(
  parts: readonly (readonly [file: string, load: () => Promise<unknown>])[],
): Promise<void> {
  for (const [, load] of parts) {
    await load();
    await inputTurn();
  }
}

/** The part that the most of the others need. */
const CORE = "chat/tui/app-parts/core.ts";
type Packed = readonly (string | (() => Promise<unknown>))[];
/**
 * In the installed program: the files with the app's code, in portions that each hold the loop for a moment only. bundle.mjs
 * (bundle-chat-parts.mjs) writes them in place of these words: first what reads the folder, then the rest. The workspace build loads the
 * parts above.
 */
const PACKED_FOLDER: Packed = ["omega-packed-folder"];
const PACKED_APP: Packed = ["omega-packed-app"];
const packed = (files: Packed) =>
  files.filter((load) => typeof load === "function").map((load) => ["packed", load] as const);

/** `behindFolder` runs between two parts, once the code that reads the folder is there. */
export async function loadChatApp(
  behindFolder?: () => Promise<void>,
): Promise<typeof import("./entry.js")> {
  const isPacked = packed(PACKED_APP).length > 0;
  const at = CHAT_APP_PARTS.findIndex(([file]) => file === CORE) + 1;
  await loadInParts(isPacked ? packed(PACKED_FOLDER) : CHAT_APP_PARTS.slice(0, at));
  await behindFolder?.();
  await loadInParts(isPacked ? packed(PACKED_APP) : CHAT_APP_PARTS.slice(at));
  return import("./entry.js");
}
