import type { SessionSearchResult } from "./session-search.js";
import { sanitizeExternalTerminalText } from "./terminal-text-sanitizer.js";

/**
 * What a person reads after a command about a whole chat. The ids, counts and records stay in the JSON forms and in what a script reads;
 * a person knows a chat by its name or by what was said in it.
 */
const inOneLine = (text: string): string =>
  sanitizeExternalTerminalText(text).replace(/\s+/gu, " ").trim();
const block = (...lines: readonly string[]): string =>
  `\n${lines.map((line) => `  ${line}\n`).join("")}`;
const messages = (count: number): string => `${count} message${count === 1 ? "" : "s"}`;

/** After `/title`. `isNew`: a name was given or taken away just now. */
export function nameInWords(name: string | undefined, isNew: boolean): string {
  if (name === undefined)
    return block(
      isNew
        ? "This chat has no name of its own any more."
        : "This chat has no name yet. /title and a few words give it one.",
    );
  return block(
    isNew
      ? `This chat is called "${inOneLine(name)}" now.`
      : `This chat is called "${inOneLine(name)}".`,
  );
}

/** After `/fork`. */
export function copyInWords(
  fork: { readonly ok: boolean; readonly turns: number; readonly reason?: string },
  name: string,
  isPart: boolean,
): string {
  if (fork.ok)
    return block(
      `You are in a copy of the chat now${isPart ? `, with its first ${messages(fork.turns)}` : ""}. The chat itself stays as it is: /resume`,
    );
  return block(
    fork.reason === "session_exists"
      ? `No copy was made: there is a chat called ${inOneLine(name)} already. Give another name.`
      : `No copy was made, and you are still in the same chat: ${inOneLine(fork.reason ?? "it could not be saved")}.`,
  );
}

/** After `/history --all <words>`. `names` holds what the chats of this folder are called by, by id; one of another folder has only its day. */
export function foundInWords(
  result: SessionSearchResult,
  names: ReadonlyMap<string, string | undefined> = new Map(),
): string {
  const said = `"${inOneLine(result.query).slice(0, 80)}"`;
  if (result.hits.length === 0)
    return block(`No saved chat holds ${said}. Fewer or shorter words find more.`);
  const rows = result.hits.flatMap((hit) => {
    const text = hit.matches.find(({ field }) => field === "content")?.snippet;
    const name = inOneLine(hit.title ?? names.get(hit.sessionId) ?? "").slice(0, 80);
    return [
      [name, hit.createdAt.slice(0, 10), hit.current ? "this chat" : ""]
        .filter(Boolean)
        .join(" · "),
      ...(text === undefined ? [] : [`  ${inOneLine(text)}`]),
    ];
  });
  const more = result.sessionsMatched - result.hits.length;
  return block(
    `${result.sessionsMatched} chat${result.sessionsMatched === 1 ? " holds" : "s hold"} ${said}:`,
    ...rows,
    ...(more > 0 ? [`and ${more} more.`] : []),
    "To open one: /resume, and type the same words there.",
  );
}
