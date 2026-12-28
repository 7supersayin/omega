/**
 * Whose an entry is that a chat saved for its session: a shared page (share-surface.ts) or an offloaded run (session-handoff.ts). The entry
 * names its user in `ownerId`, and says `null` there when its chat had none. One of an earlier release says neither: then the saved chats of
 * its session tell, as for a plan (plan-user.ts).
 */
import { ownField } from "../own-fields.js";
import { savedChats, USER_UNCLEAR, usersOfFile, type ChatPlanUser } from "./plan-user.js";

export interface SessionEntry {
  readonly sessionId: string;
  readonly ownerId?: string | null;
  readonly createdAt?: string;
}

/** `yes`: this chat may list and use it. `no`: it is another user's. `unclear`: nothing says whose it is, so no chat lists it. */
export type EntryAnswer = "yes" | "no" | "unclear";

/** The rule for one command: the saved chats are asked at most once. */
export function sessionEntryRule(
  workspaceRoot: string,
  who: ChatPlanUser,
): (entry: SessionEntry) => EntryAnswer {
  const userId = ownField(who, "userId");
  let sessions: ReturnType<typeof savedChats> | "not asked" = "not asked";
  return (entry) => {
    const owner: unknown = ownField(entry, "ownerId");
    if (owner === null) return "yes";
    if (owner === USER_UNCLEAR) return "unclear";
    if (typeof owner === "string" && owner !== "") return owner === userId ? "yes" : "no";
    if (sessions === "not asked") sessions = savedChats(workspaceRoot, who.sessionStorePath);
    if (sessions === undefined) return "unclear";
    // A chat that began after the entry was made did not make it.
    const made = Date.parse(ownField(entry, "createdAt") ?? "");
    const id = ownField(entry, "sessionId") ?? "";
    const users = usersOfFile(
      sessions,
      (session) => session === id,
      Number.isNaN(made) ? Infinity : made,
    );
    if (users.size === 0)
      return sessions.some(({ user }) => user !== undefined) ? "unclear" : "yes";
    if (users.size > 1 || users.has(null)) return "unclear";
    // As with memories: what a chat without a user made is the project's.
    const [user] = [...users];
    return user === undefined || user === userId ? "yes" : "no";
  };
}
