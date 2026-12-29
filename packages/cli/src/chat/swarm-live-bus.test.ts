import { describe, expect, it } from "vitest";
import {
  type LiveSwarm,
  SwarmLiveBus,
  type SwarmFacts,
  type SwarmPart,
  SwarmPlaces,
} from "./swarm-live-bus.js";

const facts = (parts: number, more: Partial<SwarmFacts> = {}): SwarmFacts => ({
  chat: "chat-1",
  about: "make the checkout fast",
  parts: Array.from({ length: parts }, (_, index) => ({
    id: `p${index + 1}`,
    goal: `part ${index + 1}`,
  })),
  isBeside: true,
  place: {},
  widthOf: (agents) => Math.min(16, agents === 0 ? 16 : agents),
  ...more,
});
const person = (text: string) => ({ text, from: "person" }) as const;
const opened = (
  swarm: LiveSwarm,
  grows: () => Promise<string | undefined> = async () => undefined,
) =>
  swarm.opens({ grows, secretRead: () => undefined, stops: () => false, hasRead: () => undefined });
const texts = (notes: readonly { readonly text: string }[]) => notes.map(({ text }) => text);

describe("what is said to a swarm", () => {
  it("is read by those that work at their next step, and by the others before they begin", async () => {
    const swarm = new SwarmLiveBus().begin(facts(3));
    swarm.begins("p1", {});
    swarm.begins("p2", {});
    const said = swarm.say(person("use the new prices"));
    expect([said.now.length, said.later.length]).toEqual([2, 1]);
    expect(texts(swarm.take("p1"))).toEqual(["use the new prices"]);
    expect(swarm.take("p1")).toEqual([]);
    swarm.begins("p3", {});
    expect(texts(swarm.beforeItBegins("p3"))).toEqual(["use the new prices"]);
    swarm.ends("p2", "failed");
    expect(await said.heard).toEqual({ read: 1, missed: 1 });
  });

  it("reaches one agent alone, also one that has not begun", () => {
    const swarm = new SwarmLiveBus().begin(facts(2));
    swarm.begins("p1", {});
    swarm.say(person("only you"), [swarm.agents.get("p2")!]);
    expect(swarm.take("p1")).toEqual([]);
    swarm.begins("p2", {});
    expect(texts(swarm.beforeItBegins("p2"))).toEqual(["only you"]);
  });

  it("reaches nobody who has ended", async () => {
    const swarm = new SwarmLiveBus().begin(facts(1));
    swarm.begins("p1", {});
    swarm.ends("p1", "done");
    const said = swarm.say(person("too late"));
    expect(said.now).toEqual([]);
    expect(await said.heard).toEqual({ read: 0, missed: 0 });
  });
});

describe("whom somebody means", () => {
  const roles = (...of: readonly string[]): readonly (SwarmPart & { readonly id: string })[] =>
    of.map((role, index) => ({ id: `p${index + 1}`, goal: `do ${role}`, role }));
  const agentsOf = (found: ReturnType<SwarmLiveBus["find"]>) =>
    "why" in found ? found.why : found.agents?.map(({ part }) => part);

  it("is found by the name on the board, the role, the file, or the beginning of a name", () => {
    const bus = new SwarmLiveBus();
    const parts = [
      { id: "p1", goal: "a", role: "backend", files: ["src/server.js"] },
      { id: "p2", goal: "b", role: "researcher" },
    ];
    bus.begin(facts(0, { parts }));
    bus.names = () =>
      new Map([
        ["p1", "Server writer"],
        ["p2", "Price reader"],
      ]);
    for (const agent of ["server-writer", "BACKEND", "server.js", "serv"])
      expect(agentsOf(bus.find("chat-1", { agent }))).toEqual(["p1"]);
    expect(agentsOf(bus.find("chat-1", { agent: "price" }))).toEqual(["p2"]);
    expect(agentsOf(bus.find("chat-1", { agent: "tester" }))).toBe(
      "No agent called tester works now. These do: Server writer, Price reader.",
    );
  });

  it("is everybody of a role, and never a guess between two names", () => {
    const bus = new SwarmLiveBus();
    bus.begin(facts(0, { parts: roles("backend", "backend", "tests") }));
    bus.names = () =>
      new Map([
        ["p1", "Cart reader"],
        ["p2", "Cart writer"],
        ["p3", "Tests"],
      ]);
    expect(agentsOf(bus.find("chat-1", { agent: "backend" }))).toEqual(["p1", "p2"]);
    expect(agentsOf(bus.find("chat-1", { agent: "cart" }))).toBe(
      "cart fits several agents: Cart reader, Cart writer.",
    );
  });

  it("is the newest swarm of this chat, or the one that is named", () => {
    const bus = new SwarmLiveBus();
    const [first, second] = [bus.begin(facts(1)), bus.begin(facts(1))];
    const other = bus.begin(facts(1, { chat: "chat-2" }));
    expect([first.id, second.id, other.id]).toEqual(["swarm-1", "swarm-2", "swarm-1"]);
    expect(bus.find("chat-1", {})).toEqual({ swarm: second });
    expect(bus.find("chat-1", { swarm: "SWARM-1" })).toEqual({ swarm: first });
    expect(bus.find("chat-1", { swarm: "swarm-9" })).toEqual({
      why: "swarm-9 does not work now. These do: swarm-1, swarm-2.",
    });
    bus.over(second);
    expect(bus.find("chat-1", {})).toEqual({ swarm: first });
    expect(bus.find("chat-3", {})).toEqual({ why: "No swarm works now." });
  });
});

describe("agents that join", () => {
  it("wait for a place like all others, and none joins a swarm that has ended", async () => {
    const bus = new SwarmLiveBus();
    const swarm = bus.begin(facts(2));
    // Before its run is there nobody could start them.
    expect(await swarm.add([{ goal: "more" }], { from: "person" })).toMatchObject({
      ok: false,
      isOver: true,
    });
    opened(swarm);
    const added = await swarm.add([{ goal: "a" }, { goal: "b" }], { from: "omega", asked: 40 });
    expect(added).toMatchObject({ ok: true, agents: ["added-1-1", "added-1-2"] });
    expect(swarm.agents.size).toBe(4);
    bus.over(swarm);
    expect(await swarm.add([{ goal: "c" }], { from: "person" })).toMatchObject({
      ok: false,
      isOver: true,
    });
  });

  it("make a swarm wider when the person names their number, and never narrower", async () => {
    const width = (agents: number, asked: number | undefined): number =>
      Math.min(agents, asked ?? 16, 32);
    const swarm = new SwarmLiveBus().begin(facts(40, { widthOf: width }));
    opened(swarm);
    expect(swarm.most).toBe(16);
    await swarm.add([{ goal: "a" }], { from: "person", asked: 2 });
    expect(swarm.most).toBe(16);
    await swarm.add([{ goal: "b" }], { from: "person", asked: 100 });
    expect(swarm.most).toBe(32);
  });

  it("leave no trace when they cannot be started", async () => {
    const swarm = new SwarmLiveBus().begin(facts(2));
    opened(swarm, async () => "that file is taken");
    expect(await swarm.add([{ goal: "a", files: ["x.js"] }], { from: "person" })).toEqual({
      ok: false,
      why: "that file is taken",
    });
    expect(swarm.agents.size).toBe(2);
  });
});

const soon = async (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("the places of all swarms", () => {
  const begun = async (places: SwarmPlaces, swarm: LiveSwarm, part: string): Promise<boolean> => {
    let is = false;
    void places.take(swarm, part).then(() => (is = true));
    await soon();
    return is;
  };

  it("give a second swarm its first agent at once, and the next free place before the large one", async () => {
    const bus = new SwarmLiveBus();
    const places = new SwarmPlaces(4);
    const [large, small] = [bus.begin(facts(10)), bus.begin(facts(2))];
    for (const part of ["p1", "p2", "p3", "p4"])
      expect(await begun(places, large, part)).toBe(true);
    expect(await begun(places, large, "p5")).toBe(false);
    expect(await begun(places, small, "p1")).toBe(true);
    let next = "";
    void places.take(small, "p2").then(() => (next = "small"));
    places.leave(large, "p1");
    await soon();
    // Five at work of four places: the first one that leaves only makes up for that.
    expect(next).toBe("");
    places.leave(large, "p2");
    await soon();
    expect(next).toBe("small");
  });

  it("hold a swarm to its own width, and let nobody begin while the person holds it", async () => {
    const bus = new SwarmLiveBus();
    const places = new SwarmPlaces(32);
    const swarm = bus.begin(facts(5, { widthOf: () => 2 }));
    expect(await begun(places, swarm, "p1")).toBe(true);
    expect(await begun(places, swarm, "p2")).toBe(true);
    expect(await begun(places, swarm, "p3")).toBe(false);
    swarm.isHeld = true;
    places.leave(swarm, "p1");
    expect(places.inUse).toBe(1);
    swarm.isHeld = false;
    places.look();
    expect(places.inUse).toBe(2);
  });

  it("a wait that is stopped takes no place", async () => {
    const places = new SwarmPlaces(1);
    const bus = new SwarmLiveBus();
    const swarm = bus.begin(facts(2));
    await places.take(swarm, "p1");
    const stop = new AbortController();
    const waits = places.take(swarm, "p2", stop.signal);
    stop.abort();
    await waits;
    places.leave(swarm, "p1");
    expect(places.inUse).toBe(0);
  });

  it("know the usual width of a swarm that plans its parts itself", () => {
    expect(new SwarmLiveBus().begin(facts(0)).most).toBe(16);
  });
});
