import { describe, expect, it } from "vitest";
import {
  type LiveSwarm,
  MOST_IN_A_SWARM,
  MOST_IN_ALL_SWARMS,
  MOST_SAID_KEPT,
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
    expect(added).toMatchObject({ ok: true, agents: ["part-3", "part-4"] });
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

describe("the limits of a swarm that grows", () => {
  const goals = (many: number): readonly SwarmPart[] =>
    Array.from({ length: many }, (_, at) => ({ goal: `more ${at}` }));
  const more = async (swarm: LiveSwarm, many: number) => swarm.add(goals(many), { from: "omega" });

  it("count all that it ever had, however small each call is, and those that are done too", async () => {
    const swarm = new SwarmLiveBus().begin(facts(2));
    const started: number[] = [];
    swarm.opens({
      grows: async (agents) => void started.push(agents.length),
      secretRead: () => undefined,
      stops: () => false,
      hasRead: () => undefined,
    });
    expect(await more(swarm, MOST_IN_A_SWARM - 3)).toMatchObject({ ok: true });
    for (const { part } of swarm.open()) swarm.ends(part, "done");
    expect(await more(swarm, 1)).toMatchObject({ ok: true });
    expect(await more(swarm, 1)).toEqual({
      ok: false,
      why: "swarm-1 has room for 0 more agents: one swarm has up to 10,000, those that are done counted too.",
    });
    expect(swarm.agents.size).toBe(MOST_IN_A_SWARM);
    expect(started).toEqual([MOST_IN_A_SWARM - 3, 1]);
  });

  it("hold for calls at the same time: each has its room before the next one asks", async () => {
    const swarm = new SwarmLiveBus().begin(facts(0));
    let let_ = (): void => undefined;
    const door = new Promise<void>((resolve) => (let_ = resolve));
    opened(swarm, async () => door.then(() => undefined));
    const calls = Array.from({ length: 5 }, async () => more(swarm, 4_000));
    expect(swarm.agents.size).toBe(8_000);
    let_();
    expect((await Promise.all(calls)).map(({ ok }) => ok)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it("hold for all swarms of a chat together, and a swarm that is over gives its room back", async () => {
    const bus = new SwarmLiveBus();
    const swarms = [1, 2, 3].map(() => bus.begin(facts(0)));
    for (const swarm of swarms) opened(swarm);
    const [one, two, three] = swarms as [LiveSwarm, LiveSwarm, LiveSwarm];
    expect(await more(one, MOST_IN_A_SWARM)).toMatchObject({ ok: true });
    expect(await more(two, MOST_IN_ALL_SWARMS - MOST_IN_A_SWARM - 5)).toMatchObject({ ok: true });
    expect(await more(three, 6)).toEqual({
      ok: false,
      why: "There is room for 5 more agents: all swarms that work now have up to 20,000 together.",
    });
    expect(three.agents.size).toBe(0);
    bus.over(one);
    expect(await more(three, 6)).toMatchObject({ ok: true });
  });

  it("keep only the newest of what was said, and tell of the rest that nobody read it", async () => {
    const swarm = new SwarmLiveBus().begin(facts(2));
    swarm.begins("p1", {});
    const first = swarm.say(person("word 0"));
    for (let at = 1; at <= MOST_SAID_KEPT; at += 1) swarm.say(person(`word ${at}`));
    expect(await first.heard).toEqual({ read: 0, missed: 1 });
    expect(swarm.saidByPerson).toHaveLength(MOST_SAID_KEPT);
    expect(texts(swarm.take("p1"))[0]).toBe("word 1");
    expect(texts(swarm.beforeItBegins("p2")).at(-1)).toBe(`word ${MOST_SAID_KEPT}`);
  });
});

describe("a swarm that ends while agents join", () => {
  it.each([
    [false, { ok: false, isOver: true, why: "swarm-1 has ended, so nobody can join it any more." }],
    [true, { ok: false, why: "swarm-1 was stopped, so nobody joins it." }],
  ])("(stopped: %s) takes nobody, and says so at once", async (isStopped, said) => {
    const bus = new SwarmLiveBus();
    const swarm = bus.begin(facts(1));
    let start = (_?: string): void => undefined;
    opened(swarm, () => new Promise((resolve) => (start = resolve)));
    const adding = swarm.add([{ goal: "late" }], { from: "omega" });
    expect(swarm.agents.size).toBe(2);
    bus.over(swarm, isStopped);
    // It does not wait for whoever still makes a copy or a worktree.
    expect(await adding).toEqual(said);
    expect(swarm.agents.size).toBe(1);
    start();
    await soon();
    expect([swarm.agents.size, swarm.open().length]).toEqual([1, 0]);
    expect(await swarm.add([{ goal: "later" }], { from: "person" })).toEqual(said);
    // Nor does one of its own begin again.
    expect(swarm.begins("p1", {}).state).toBe("stopped");
    expect(swarm.begins("unknown", {}).state).toBe("stopped");
  });

  it("sends all away that wait for a place, and gives its places to the others", async () => {
    const bus = new SwarmLiveBus();
    const [one, two] = [bus.begin(facts(4)), bus.begin(facts(4))];
    const places = new SwarmPlaces(2);
    expect(await places.take(one, "p1")).toBe(true);
    expect(await places.take(two, "p1")).toBe(true);
    const ofOne = ["p2", "p3"].map(async (part) => places.take(one, part));
    const ofTwo = places.take(two, "p2");
    one.close();
    places.leave(one, "p1");
    expect(await ofTwo).toBe(true);
    places.gone(one);
    expect(await Promise.all(ofOne)).toEqual([false, false]);
    expect(await places.take(one, "p4")).toBe(false);
    places.leave(two, "p1");
    places.leave(two, "p2");
    expect(places.inUse).toBe(0);
  });
});
