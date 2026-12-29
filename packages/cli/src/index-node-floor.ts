import { isBuiltin } from "node:module";
import { ownField, regExpTest } from "./own-fields.js";

const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 18;
const DEFAULT_NODE_TOO_OLD =
  "omega requires Node.js 22.18 or later (this is {version}).\n" +
  "It uses Node's built-in node:sqlite, available without a flag from Node 22.13, and loads\n" +
  "TypeScript through type stripping, on by default from Node 22.18.\n\n" +
  "  Homebrew   brew install node\n" +
  "  nvm        nvm install 22.18 && nvm use 22.18\n" +
  "  download   https://nodejs.org/en/download\n\n" +
  "Then re-run: omega --version\n";

const OLD_NODE_ERROR_CODES = new Set([
  "ERR_UNKNOWN_BUILTIN_MODULE",
  "ERR_UNKNOWN_FILE_EXTENSION",
  "ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING",
]);

const OLD_NODE_ERROR_PATTERN =
  /node:sqlite|does not provide an export named|Invalid flags supplied to RegExp|Unknown file extension "\.ts"|ERR_UNKNOWN_BUILTIN_MODULE|ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/u;

function isBelowNodeFloor(version: string): boolean {
  const clean = version.startsWith("v") ? version.slice(1) : version;
  const [major, minor] = clean.split(".").map(Number);
  return (
    !Number.isInteger(major) ||
    !Number.isInteger(minor) ||
    major! < MIN_NODE_MAJOR ||
    (major === MIN_NODE_MAJOR && minor! < MIN_NODE_MINOR)
  );
}

/**
 * Formats the clear Node >= 22.18 upgrade message when `omega.mjs` / `dist/index.js` was started
 * directly (past `omega-launch.cjs`) on a Node version missing `node:sqlite` or below 22.18.
 */
export function formatNodeTooOldError(
  error: unknown,
  options?: {
    readonly template?: string;
    readonly nodeVersion?: string;
    readonly hasSqliteBuiltin?: boolean;
  },
): string | undefined {
  const version = options?.nodeVersion ?? process.versions.node;
  const hasSqlite = options?.hasSqliteBuiltin ?? isBuiltin("node:sqlite");
  if (hasSqlite && !isBelowNodeFloor(version)) return undefined;
  if (!(error instanceof Error)) return undefined;
  const code = ownField(error as unknown as Record<string, unknown>, "code");
  const isItsFault =
    (typeof code === "string" && OLD_NODE_ERROR_CODES.has(code)) ||
    regExpTest(OLD_NODE_ERROR_PATTERN, error.message);
  if (!isItsFault) return undefined;
  const shown = version.startsWith("v") ? version : `v${version}`;
  return (options?.template ?? DEFAULT_NODE_TOO_OLD).replace("{version}", shown);
}
