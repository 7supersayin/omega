import type { ChatMcpBridgeDiagnostic } from "../mcp-bridge.js";

type Failed = Pick<ChatMcpBridgeDiagnostic, "failure" | "note"> &
  Partial<Pick<ChatMcpBridgeDiagnostic, "name">>;

const NAMES_WHAT_IS_NEEDED = new Set(["needs-oauth", "needs-key"]);

/**
 * Why `/mcp reconnect` brought no server back: one line for each failed server. One that wants a sign-in or a key: the
 * first line of its note, which names the command or the variable. Any other: `inPlainWords`, what happened and what the
 * server itself said, and at the end where the next step stands; without such words the first line of its note. The
 * `details:` line under it holds the error of the connection and stays out, and so does the credential-store note, whose
 * first line quotes the error. Undefined when no failed server has such a line.
 */
export function mcpReconnectFailureNote(
  unavailable: readonly Failed[],
  inPlainWords?: (name: string) => string | undefined,
): string | undefined {
  let isPlain = false;
  const lines = unavailable.flatMap(({ failure, name, note }) => {
    if (failure === "credential-store") return [];
    if (name !== undefined && !(failure !== undefined && NAMES_WHAT_IS_NEEDED.has(failure))) {
      const plain = inPlainWords?.(name);
      if (plain !== undefined) {
        isPlain = true;
        return [plain];
      }
    }
    if (failure === undefined) return [];
    const reason = note.split("\n")[0]!.trim();
    if (reason.length === 0) return [];
    return [reason];
  });
  if (lines.length === 0) return undefined;
  return [...lines, ...(isPlain ? ["/mcp shows what to do."] : [])].join("\n");
}
