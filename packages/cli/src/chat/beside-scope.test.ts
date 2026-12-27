/** What a swarm that goes on beside the chat may do stays what it was when it began, whatever the person writes or chooses later. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createUntrustedTurnReadTracker, trifectaEgressGate } from "./approval-gate.js";
import {
  type BesideScope,
  type KeepsForMessage,
  levelBeside,
  runBeside,
  trustedBeside,
} from "./beside-scope.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import { settledResultsRow } from "./settled-lane-results.js";
import { answerToWeb } from "./web-yes.js";

const STANDING = { trustedFolder: true, fenced: true } as const;
/** A swarm begins: what it is given, and how it is over. */
function begin(...keepers: readonly KeepsForMessage[]) {
  const holds = keepers.map((keeper) => ({ keeper, ...keeper.hold() }));
  const scope: BesideScope = {
    signal: new AbortController().signal,
    level: "default",
    trusted: true,
    held: new Map(holds.map(({ keeper, held }) => [keeper, held])),
    wiring: undefined,
    room: (wanted) => wanted,
  };
  return {
    inside: <T>(run: () => T): T => runBeside(scope, run),
    over: () => {
      for (const { release } of holds) release();
    },
  };
}
const web = (answers: SessionToolApprovals, url: string) =>
  answerToWeb("web_fetch", { url }, answers, STANDING)!;
const PAGE = "https://made-up.example/a";

describe("the answers of the person", () => {
  /** An agent works, and its card about a page is answered with no. */
  function afterNo() {
    const answers = new SessionToolApprovals();
    answers.nextMessage("look at the shop, use a swarm");
    answers.facts.noteHelper("run-1");
    answers.facts.noteRead("the price table of the shop");
    const swarm = begin(answers);
    swarm.inside(() => web(answers, PAGE).asks())("no");
    return { answers, swarm };
  }

  it("a no for this message holds in the swarm after the next message, and the chat may ask again", () => {
    const { answers, swarm } = afterNo();
    // The same message: it holds for Omega too, as the card says.
    expect(web(answers, PAGE).ended() ?? web(answers, PAGE).unasked()).toBeDefined();
    answers.nextMessage("what is the weather?");
    expect(swarm.inside(() => web(answers, PAGE).unasked())).toBeDefined();
    expect(web(answers, PAGE).unasked()).toBeUndefined();
  });

  it("control: without a swarm that holds it the next message takes the no back", () => {
    const { answers, swarm } = afterNo();
    swarm.over();
    answers.nextMessage("what is the weather?");
    expect(web(answers, PAGE).unasked()).toBeUndefined();
  });

  it("a yes for the next message is not one for the swarm of the message before", () => {
    const answers = new SessionToolApprovals();
    answers.nextMessage("look at the shop, use a swarm");
    const swarm = begin(answers);
    answers.nextMessage("open what you need");
    const sites = ["made-up.example"];
    answers.madeUpOnCard(STANDING, sites)();
    answers.pagesOnCard(STANDING, false)();
    expect(answers.allowsMadeUpForMessage(STANDING, sites)).toBe(true);
    expect(answers.allowsPages(STANDING)).toBe(true);
    expect(swarm.inside(() => answers.allowsMadeUpForMessage(STANDING, sites))).toBe(false);
    expect(swarm.inside(() => answers.allowsPages(STANDING))).toBe(false);
  });

  it("a yes on a card of the swarm is the swarm's, also when the screen gives it after the next message", () => {
    const answers = new SessionToolApprovals();
    answers.nextMessage("look at the shop, use a swarm");
    const swarm = begin(answers);
    const sites = ["made-up.example"];
    const yes = swarm.inside(() => answers.madeUpOnCard(STANDING, sites));
    answers.nextMessage("what is the weather?");
    yes();
    expect(swarm.inside(() => answers.allowsMadeUpForMessage(STANDING, sites))).toBe(true);
    expect(answers.allowsMadeUpForMessage(STANDING, sites)).toBe(false);
    // Taken back by the person: for everybody.
    answers.endPages();
    expect(swarm.inside(() => answers.allowsMadeUpForMessage(STANDING, sites))).toBe(false);
  });

  it("an answer for the whole chat counts for the swarm too, and so does taking it back", () => {
    const answers = new SessionToolApprovals();
    answers.nextMessage("look at the shop, use a swarm");
    const swarm = begin(answers);
    answers.nextMessage("what is the weather?");
    answers.pagesOnCard(STANDING, true)();
    expect(swarm.inside(() => answers.allowsPages(STANDING))).toBe(true);
    answers.clear();
    expect(swarm.inside(() => answers.allowsPages(STANDING))).toBe(false);
  });

  it("an address that the person types later is not one they gave the swarm", () => {
    const answers = new SessionToolApprovals();
    answers.nextMessage("look at the shop, use a swarm");
    answers.facts.noteRead("the price table of the shop");
    const swarm = begin(answers);
    answers.nextMessage(`open ${PAGE}`);
    expect(answers.facts.about(PAGE, false).isTyped).toBe(true);
    expect(swarm.inside(() => answers.facts.about(PAGE, false))).toMatchObject({
      isTyped: false,
      isGuess: true,
    });
  });

  it("the copy of the facts forgets no field", () => {
    const source = readFileSync(new URL("./card-facts.ts", import.meta.url), "utf8");
    const whole = source.slice(source.indexOf("export class CardFacts {"));
    const fields = [...whole.matchAll(/^ {2}(?:readonly )?(#\w+)(?=[ :;]| =)(?!.*\{$)/gmu)]
      .map(([, name]) => name!)
      .filter((name) => !new RegExp(`^ {2}(?:get )?${name}\\(`, "mu").test(whole));
    const copy = whole.slice(
      whole.indexOf("  copy(): CardFacts {"),
      whole.indexOf("    return copy;\n"),
    );
    expect(fields.length).toBeGreaterThan(40);
    expect(fields.filter((name) => !copy.includes(`copy.${name}`))).toEqual([]);
  });
});

describe("what was read", () => {
  const agent = { id: "omega-chat" };
  const of = (runId: string) => ({ agent, runId }) as never;
  const run = (runId: string) => ({ agentId: "omega-chat", context: { runId } }) as never;

  /** A turn that reads a secret and a page in the tool call that starts a swarm; the swarm goes on when the turn is over. */
  async function turnWithSwarm(holds: boolean) {
    const tracker = createUntrustedTurnReadTracker();
    const { middleware } = tracker;
    const ask = trifectaEgressGate(() => "default", tracker).approvalRequired;
    const fetches = { id: "f", name: "web_fetch", arguments: { url: PAGE } };
    const asks = (): boolean => ask(undefined, fetches) !== undefined;
    middleware.beforeAgent!(run("turn-1"));
    let swarm: ReturnType<typeof begin> | undefined;
    let reads = (): void => {};
    let isAsked = (): boolean => false;
    let ends = (): void => {};
    await middleware.wrapToolCall!(
      { id: "d", name: "delegate_to_society", arguments: {} } as never,
      (async () => {
        swarm = begin(...(holds ? [tracker.keeper] : []));
        const inside = <T>(act: () => T) => swarm!.inside(act);
        // The swarm goes on from here, also when this call and its turn are over.
        const { AsyncResource } = await import("node:async_hooks");
        const own = new AsyncResource("swarm");
        const later = <T>(act: () => T): T => own.runInAsyncScope(() => inside(act));
        reads = () =>
          later(() => {
            middleware.beforeAgent!(run("agent-1"));
            middleware.beforeTool!(
              { id: "s", name: "file_read", arguments: { path: ".env" } } as never,
              of("agent-1"),
            );
            middleware.afterTool!(
              { id: "w", name: "web_fetch", ok: true, content: "a page" } as never,
              { ...(of("agent-1") as object), call: fetches } as never,
            );
          });
        isAsked = () => later(asks);
        ends = () => later(() => middleware.afterAgent!(run("agent-1")));
        return { id: "d", name: "delegate_to_society", ok: true, content: "started" };
      }) as never,
      of("turn-1"),
    );
    return {
      tracker,
      middleware,
      asks,
      reads: () => reads(),
      isAsked: () => isAsked(),
      ends: () => ends(),
    };
  }

  it("the swarm still asks before it sends something out, after its message and in the next one", async () => {
    const { middleware, asks, reads, isAsked, ends, tracker } = await turnWithSwarm(true);
    reads();
    expect(isAsked()).toBe(true);
    middleware.afterAgent!(run("turn-1"));
    expect(isAsked()).toBe(true);
    middleware.beforeAgent!(run("turn-2"));
    expect(isAsked()).toBe(true);
    // The next message has read nothing: it asks no more than it did before.
    expect(asks()).toBe(false);
    // An agent that ends in the middle of the next message takes nothing of it along.
    middleware.beforeTool!(
      { id: "s2", name: "file_read", arguments: { path: ".env" } } as never,
      of("turn-2"),
    );
    middleware.afterTool!(
      { id: "w2", name: "web_fetch", ok: true, content: "a page" } as never,
      {
        ...(of("turn-2") as object),
        call: { id: "w2", name: "web_fetch", arguments: { url: PAGE } },
      } as never,
    );
    expect(asks()).toBe(true);
    ends();
    expect(asks()).toBe(true);
    expect(isAsked()).toBe(true);
    expect(tracker.turnReadEvidence().sensitiveSource).toBeDefined();
  });

  it("control: a swarm that holds nothing forgets it with the next message", async () => {
    const { middleware, reads, isAsked } = await turnWithSwarm(false);
    reads();
    expect(isAsked()).toBe(true);
    middleware.afterAgent!(run("turn-1"));
    middleware.beforeAgent!(run("turn-2"));
    expect(isAsked()).toBe(false);
  });

  it("the turn that takes the results along counts as one that has read the secret", () => {
    for (const secrets of ["file_read .env", undefined]) {
      const tracker = createUntrustedTurnReadTracker();
      tracker.middleware.beforeAgent!(run("turn-3"));
      const messages = [
        settledResultsRow("found", true, secrets),
        { role: "user", content: "hello" },
      ];
      tracker.middleware.beforeModel!({ messages } as never, of("turn-3"));
      expect(tracker.hasUntrustedTurnRead()).toBe(true);
      expect(tracker.hasSensitiveTurnRead()).toBe(secrets !== undefined);
    }
  });
});

describe("the level and the trust", () => {
  const scope = (level: BesideScope["level"], trusted: boolean): BesideScope => ({
    signal: new AbortController().signal,
    level,
    trusted,
    held: new Map(),
    wiring: undefined,
    room: (wanted) => wanted,
  });

  it("a looser level that is chosen later does not reach the swarm, a stricter one does", () => {
    expect(levelBeside("full-access")).toBe("full-access");
    runBeside(scope("default", true), () => {
      expect(levelBeside("full-access")).toBe("default");
      expect(levelBeside("auto-edit")).toBe("default");
      expect(levelBeside("plan")).toBe("plan");
    });
    runBeside(scope("full-access", true), () => expect(levelBeside("default")).toBe("default"));
  });

  it("trust that is given later does not reach it, and trust that is taken back does", () => {
    expect([trustedBeside(true), trustedBeside(false)]).toEqual([true, false]);
    runBeside(scope("default", false), () => expect(trustedBeside(true)).toBe(false));
    runBeside(scope("default", true), () => expect(trustedBeside(false)).toBe(false));
  });
});
