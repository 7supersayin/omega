import { describe, expect, it } from "vitest";
import { noteOwnWait, ownWait } from "./own-wait.js";

describe("what Omega does itself before it asks the model", () => {
  it("is told while it goes on, of several the one that began first", () => {
    expect(ownWait()).toBeUndefined();
    const before = Date.now();
    const servers = noteOwnWait("starting the MCP server github");
    const signIn = noteOwnWait("signing in again at OpenAI");
    expect(ownWait()).toMatchObject({ text: "starting the MCP server github", kind: "own" });
    expect(ownWait()!.since).toBeGreaterThanOrEqual(before);
    servers();
    servers();
    expect(ownWait()?.text).toBe("signing in again at OpenAI");
    signIn();
    expect(ownWait()).toBeUndefined();
  });
});
