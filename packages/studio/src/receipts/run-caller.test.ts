/** Studio reads who starts a run from the front's private header, and starts nothing when it cannot. */
import { describe, expect, it } from "vitest";
import {
  holdServeRunCaller,
  mayNameUser,
  openRunInCopy,
  releaseServeRunCaller,
  requestForCaller,
  SERVE_RUN_CALLER_HEADER,
  studioRunCaller,
} from "./run-caller.js";

type Context = Parameters<typeof studioRunCaller>[0];
const context = (rawHeaders: string[], mode = "serve", tokenAccepted = true) =>
  ({
    req: { rawHeaders, headers: { [rawHeaders[0]!.toLowerCase()]: rawHeaders[1] } },
    state: { identity: { mode }, devStore: {} },
    tokenAccepted,
  }) as unknown as Context;
const ada = { kind: "user", id: "ada" } as const;
const sent = (value: string) => [SERVE_RUN_CALLER_HEADER, value];
const encoded = (caller: unknown) => Buffer.from(JSON.stringify(caller)).toString("base64url");

describe("whom a run is for", () => {
  const mine = context(sent(holdServeRunCaller({ ...ada, attributes: { workspaceId: "north" } })));

  it("is settled for every start: the caller's names as sent, a session of its own, anybody else refused", async () => {
    const names = { userId: "ada", workspaceId: "north" };
    expect((await requestForCaller(mine, null, names)).request).toEqual(names);
    expect((await requestForCaller(mine, "one", { sessionId: "one" })).request).toEqual({
      sessionId: "one",
    });
    expect((await requestForCaller(mine, "one", { sessionId: "two" })).request.sessionId).toMatch(
      /^two~/,
    );
    for (const [field, value] of [
      ["userId", "bo"],
      ["workspaceId", "south"],
      ["userId", ""],
      ["workspaceId", ""],
    ])
      await expect(requestForCaller(mine, null, { [field!]: value })).rejects.toMatchObject({
        code: "forbidden",
        details: { field },
      });
  });

  it("is the caller where it repeats a stored run of somebody else, in a workspace of the caller's", async () => {
    const stored = async (request: object) =>
      (await requestForCaller(mine, null, request, { isStored: true })).request;
    expect(await stored({ userId: "bo", workspaceId: "north" })).toEqual({
      userId: "ada",
      workspaceId: "north",
    });
    expect(await stored({ userId: "ada" })).toEqual({ userId: "ada" });
    expect(await stored({})).toEqual({});
    await expect(stored({ userId: "bo", workspaceId: "south" })).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("changes in a copy of a thread only for an open run that was not the copier's already", async () => {
    const [signedIn, other] = ["ada", "bo"].map((id) => ({ "omega:caller": { kind: "user", id } }));
    const copied = (input: object) => openRunInCopy(mine, { input: "hello", ...input }, "one");
    expect(await copied({ userId: "ada", sessionId: "one", metadata: signedIn })).toBeUndefined();
    expect(await copied({ userId: "bo", metadata: other })).toEqual({
      input: "hello",
      userId: "ada",
      metadata: signedIn,
    });
    expect(await copied({ metadata: other })).toEqual({ input: "hello", metadata: signedIn });
  });

  it("is a label that stays as sent for a bridge, whose process gets none of it", async () => {
    const request = { userId: "bo", workspaceId: "south", sessionId: "tuesday" };
    expect(await requestForCaller(mine, null, request, { isBridge: true })).toMatchObject({
      caller: ada,
      request,
    });
  });
});

describe("the caller of a run", () => {
  it("is the one the front holds, until it lets go, and may name others only with the project's right", async () => {
    const key = holdServeRunCaller({ ...ada, attributes: { email: "ada@shop.test" } });
    const held = context(sent(key));
    expect(studioRunCaller(held)).toMatchObject(ada);
    for (const [name, may] of [
      ["ada", true],
      ["ADA@shop.test", true],
      ["bo", false],
    ] as const)
      expect(await mayNameUser(held, name), name).toBe(may);
    const right = context(sent(holdServeRunCaller({ ...ada, actsForUsers: true })));
    expect(await mayNameUser(right, "bo")).toBe(true);
    releaseServeRunCaller(key);
    expect(() => studioRunCaller(held)).toThrow(expect.objectContaining({ code: "forbidden" }));
  });

  it("is nobody for the token, a channel and a schedule, without a front and before a token was accepted", async () => {
    for (const actor of ["token", "service", "channel:slack:t:u", "cron"]) {
      expect(studioRunCaller(context(["x-omega-actor", actor]))).toBeUndefined();
    }
    expect(await mayNameUser(context(["x-omega-actor", "token"]), "bo")).toBe(true);
    const named = sent(holdServeRunCaller(ada));
    expect(studioRunCaller(context(named, "dev"))).toBeUndefined();
    expect(studioRunCaller(context(named, "serve", false))).toBeUndefined();
  });

  it("is the receipt's actor, without a right, where the front names only that", () => {
    const actor = (value: string) => studioRunCaller(context(["X-Omega-Actor", value]));
    expect(actor("user:ada")).toEqual(ada);
    const subject = `dispatch.v1.${encoded("zoë")}`;
    expect(actor(subject)).toEqual({ kind: "dispatch", id: "dispatch:zoë" });
  });

  it("is refused when the front names a person and not who, or in a way that cannot be read", () => {
    const named = sent(holdServeRunCaller(ada));
    for (const headers of [
      ["x-omega-actor", "user"],
      ["x-omega-actor", "user:"],
      ["x-omega-actor", "dispatch.v1.-"],
      ["x-omega-actor", "user:ada", "x-omega-actor", "user:bo"],
      [...named, ...named],
      sent("-"),
      sent(""),
      sent(encoded(ada)),
    ]) {
      expect(() => studioRunCaller(context(headers)), headers.join(" ").slice(0, 60)).toThrow(
        expect.objectContaining({ code: "forbidden" }),
      );
    }
  });
});
