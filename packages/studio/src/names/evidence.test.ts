/** What a store proves about names: from runs, receipts and memory, and what a sign-in vouches for. */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  isNearProgram,
  nameUses,
  runsForOthers,
  type MemoryNames,
  type StoredRunNames,
  type StoredStart,
} from "./evidence.js";
import { memoryNamesOf } from "./memory-names.js";
import { storedStarts } from "./name-table.js";
import { factsOf, nameNotices, type NameFacts } from "./notices.js";
import { vouchedNames } from "./vouched.js";

const at = (day: number): string => `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;
const run = (id: string, more: Partial<StoredRunNames> = {}): StoredRunNames => ({
  id,
  threadId: null,
  at: at(1),
  ...more,
});
const start = (
  runId: string | null,
  caller: string,
  threadId: string | null = null,
  day = 1,
): StoredStart => ({ runId, threadId, caller, at: at(day) });
/** The id of a thread that Studio made. */
const made = (digit: number): string => `thread_0000000${digit}-0000-4000-8000-000000000000`;
const memory = (sessionId: string, more: Partial<MemoryNames> = {}): MemoryNames => ({
  sessionId,
  runs: 1,
  firstAt: at(1),
  lastAt: at(1),
  ...more,
});
/** `kind name caller starts`, without the counts of all starts. */
const uses = (stored: Parameters<typeof nameUses>[0]): string[] =>
  nameUses(stored)
    .filter(({ kind }) => kind !== "start" && kind !== "own")
    .map(({ kind, name, caller, starts }) => `${kind} ${name} ${caller || "-"} ${starts}`)
    .sort();

describe("what a store proves", () => {
  it("is a name that a run gave, for the caller its receipt names", () => {
    const runs = [
      run("1", { userId: "Ada@Shop.test" }),
      run("2", { userId: "ada@shop.test" }),
      run("3", { userId: "a-1" }),
      run("4", { workspaceId: "north", sessionId: "tuesday" }),
    ];
    const starts = ["1", "2", "3", "4"].map((id) => start(id, "user:a-1"));
    expect(uses({ runs, starts })).toEqual([
      "session tuesday user:a-1 1",
      "user ada@shop.test user:a-1 2",
      "workspace north user:a-1 1",
    ]);
  });

  it("is a name in use, for nobody, where no receipt names one person", () => {
    const runs = ["token", "user", "user:", "dispatch:x"].map((_, id) =>
      run(String(id), { userId: "ada" }),
    );
    const starts = ["token", "user", "user:", "dispatch:x"].map((caller, id) =>
      start(String(id), caller),
    );
    expect(uses({ runs, starts })).toEqual(["user ada - 4"]);
  });

  it("is told by the run's own record where there is no receipt, and by the receipt where both speak", () => {
    const runs = [
      run("1", { userId: "ada", caller: "user:bo" }),
      run("2", { userId: "ada", caller: "user:bo" }),
    ];
    expect(uses({ runs, starts: [start("2", "token")] })).toEqual([
      "user ada - 1",
      "user ada user:bo 1",
    ]);
  });

  it("is the id of everybody who started anything, whom their runs named or not, and also when these are gone", () => {
    const starts = [
      start("1", "user:Ada@Shop.test"),
      start("2", "user:Ada@Shop.test"),
      start("3", "user:b-2"),
      start("4", "token"),
    ];
    const runs = [run("1"), run("5", { caller: "user:c-3" })];
    const own = nameUses({ runs, starts })
      .filter(({ kind }) => kind === "own")
      .map(({ name, caller, starts }) => `${name} ${caller} ${starts}`);
    expect(own).toEqual(["ada@shop.test user:Ada@Shop.test 2", "b-2 user:b-2 1", "c-3 user:c-3 1"]);
  });

  it("is also what the memory of a thread says after its runs were deleted, for the one who started them all", () => {
    const [one, two, three, four, five] = [1, 2, 3, 4, 5].map(made) as [
      string,
      string,
      string,
      string,
      string,
    ];
    const starts = [
      start(null, "user:a-1", one),
      start("1", "user:a-1", one),
      start("2", "user:a-1", one),
      start("3", "user:a-1", two),
      start("4", "user:b-2", two),
      start("5", "user:a-1", three),
      start("6", "user", three),
      start(null, "user:b-2", four),
      start("7", "user:a-1", four),
      start("8", "user:a-1", five),
    ];
    const kept = [one, two, three, four, "not-a-thread"].map((id) =>
      memory(id, { ownerId: "ada@shop.test", runs: 2 }),
    );
    expect(uses({ runs: [], starts, memory: kept })).toEqual(["user ada@shop.test user:a-1 2"]);
  });

  it("is nothing that memory says where the receipts may miss somebody", () => {
    const [one] = [made(1)];
    const kept = [memory(one, { ownerId: "ada@shop.test", firstAt: at(5), lastAt: at(6) })];
    const mine = [start("1", "user:b-2", one, 3)];
    expect(uses({ runs: [], starts: mine, memory: kept })).toEqual([
      "user ada@shop.test user:b-2 1",
    ]);
    // The receipts begin after the record: those of a server whose disk is gone, or of another one, are not here.
    expect(uses({ runs: [], starts: [start("1", "user:b-2", one, 8)], memory: kept })).toEqual([]);
    // A run on the thread, or in a session of its name, that nobody knows the starter of, or that somebody else started.
    for (const other of [
      run("9", { threadId: one }),
      run("9", { sessionId: one }),
      run("9", { sessionId: one, caller: "user:c-3" }),
    ])
      expect(
        uses({ runs: [other], starts: mine, memory: kept }).filter((use) => use.includes("ada")),
      ).toEqual([]);
    // A thread whose name somebody chose may be named like a session that was there before.
    expect(
      uses({
        runs: [],
        starts: [start("1", "user:b-2", "cust-42", 3)],
        memory: [memory("cust-42", { ownerId: "cust-42", firstAt: at(5) })],
      }),
    ).toEqual([]);
  });

  it("is only what memory adds where runs and receipts were counted before", () => {
    const one = made(1);
    const runs = [run("1", { userId: "ada", threadId: one }), run("2", { userId: "bo" })];
    const starts = [start("1", "user:a-1", one), start("2", "user:a-1")];
    expect(
      uses({ runs, starts, memory: [memory(one, { ownerId: "ada" })], isMemoryOnly: true }),
    ).toEqual(["user ada user:a-1 1"]);
  });

  it("counts a run and what it left in memory once", () => {
    const one = made(1);
    const runs = [run("1", { userId: "ada", threadId: one })];
    const starts = [start("1", "user:a-1", one), start("2", "user:a-1", one)];
    expect(uses({ runs, starts, memory: [memory(one, { ownerId: "ada", runs: 2 })] })).toEqual([
      "user ada user:a-1 2",
    ]);
    expect(uses({ runs, starts, memory: [memory(one, { ownerId: "ada" })] })).toEqual([
      "user ada user:a-1 1",
    ]);
  });

  it("gives a session with a thread's name to the thread's runs too", () => {
    const runs = [
      run("1", { threadId: "one" }),
      run("2", { threadId: "one" }),
      run("3", { sessionId: "one" }),
    ];
    const starts = [
      start("1", "user:a-1", "one"),
      start("2", "user:a-1", "one"),
      start("3", "user:b-2"),
    ];
    expect(uses({ runs, starts })).toEqual(["session one user:a-1 2", "session one user:b-2 1"]);
  });

  it("reads memory by session, owner and workspace, up to the time it is asked for", () => {
    const record = (day: number, runId: string, more: object = {}) => ({
      ownerId: "ada",
      createdAt: at(day),
      metadata: { sessionId: "one", runId },
      ...more,
    });
    const records = [
      record(1, "1"),
      record(2, "1"),
      record(3, "2"),
      record(9, "3"),
      record(1, "4", { sessionId: "two", workspaceId: "north" }),
      { ownerId: "ada", createdAt: at(1) },
    ];
    expect(memoryNamesOf(records, at(5))).toEqual([
      {
        sessionId: "one",
        ownerId: "ada",
        workspaceId: undefined,
        runs: 2,
        firstAt: at(1),
        lastAt: at(3),
      },
      {
        sessionId: "two",
        ownerId: "ada",
        workspaceId: "north",
        runs: 1,
        firstAt: at(1),
        lastAt: at(1),
      },
    ]);
  });
});

describe("the receipts of a store", () => {
  it("name the caller of each run that they started, repeated, forked or asked for in chat, and of each new thread", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE omega_audit_log (recorded_at TEXT, authorization_json TEXT)");
    const receipt = (action: string, operationId: string, runId: string | null) =>
      db.prepare("INSERT INTO omega_audit_log VALUES (?, ?)").run(
        at(2),
        JSON.stringify({
          metadata: {
            studioReceipt: {
              action,
              operationId,
              runId,
              threadId: "one",
              actor: `user:${runId}`,
              at: at(1),
            },
          },
        }),
      );
    receipt("run.start", "createRun", "1");
    receipt("run.replay", "rerunRun", "2");
    receipt("run.fork", "updateThreadState", "3");
    for (const [index, operation] of [
      "sendChatMessage",
      "editChatMessage",
      "retryChatReply",
    ].entries())
      receipt("write", operation, String(index + 4));
    receipt("run.resume", "resumeRun", "7");
    receipt("thread.create", "createThread", null);
    db.prepare("INSERT INTO omega_audit_log VALUES ('', 'no receipt')").run();
    expect(storedStarts(db as never)).toEqual(
      ["1", "2", "3", "4", "5", "6", null].map((runId) => ({
        runId,
        threadId: "one",
        caller: `user:${runId}`,
        at: at(1),
      })),
    );
    db.close();
  });
});

describe("a caller that runs for others", () => {
  it("named three others, none nearly always and hardly ever itself or nobody, or ten whatever the shares", () => {
    for (const [others, named, most, starts, isProgram] of [
      [0, 0, 0, 5, false],
      [1, 100, 100, 100, false],
      [2, 100, 50, 100, false],
      [3, 100, 80, 100, true],
      [3, 100, 81, 100, false],
      [3, 90, 30, 100, true],
      [3, 89, 30, 100, false],
      [9, 1000, 900, 1000, false],
      [10, 1000, 991, 1000, true],
      [10, 10, 1, 1000, true],
    ] as const) {
      const past = { others, named, most, starts };
      expect(runsForOthers(past), JSON.stringify(past)).toBe(isProgram);
      expect(isNearProgram(past), JSON.stringify(past)).toBe(!isProgram && others >= 2);
    }
  });
});

describe("the names a sign-in vouches for", () => {
  const users = (attributes: unknown): string[] =>
    [...vouchedNames("a-1", attributes).users].sort();

  it("are the caller's id, its ids and its checked addresses, also one level down", () => {
    expect(users(undefined)).toEqual(["a-1"]);
    expect(
      users({
        email: "Ada@Shop.test",
        sub: 7,
        claims: { oid: "o" },
        user: { emailAddresses: [{ emailAddress: "b@shop.test" }] },
      }),
    ).toEqual(["7", "a-1", "ada@shop.test", "b@shop.test", "o"]);
  });

  it("are none that is not checked, not a name of the caller or not the project's own word", () => {
    expect(
      users({
        email: "ada@shop.test",
        email_verified: false,
        emails: [{ value: "b@shop.test", verified: false }],
      }),
    ).toEqual(["a-1"]);
    expect(
      users({
        role: "admin",
        name: "Bo",
        preferred_username: "bo",
        managerId: "bo",
        friends: [{ id: "bo" }],
      }),
    ).toEqual(["a-1"]);
    expect(users(Object.create({ email: "ada@shop.test" }))).toEqual(["a-1"]);
  });

  it("are no address that any level marks as not checked, in any of the usual words, and its copy on another level neither", () => {
    const email = "ada@shop.test";
    for (const mark of [
      { email_verified: false },
      { email_verified: "false" },
      { email_verified: "False" },
      { email_verified: 0 },
      { verified_email: false },
      { emailVerified: false },
      { isEmailVerified: false },
      { email_confirmed: false },
      { email_confirmed_at: null },
      { verified: false },
    ]) {
      const word = JSON.stringify(mark);
      expect(users({ email, ...mark }), word).toEqual(["a-1"]);
      expect(users({ email, claims: { email, ...mark } }), word).toEqual(["a-1"]);
      expect(users({ email, claims: mark }), word).toEqual(["a-1"]);
    }
    // Nor through another field: an identity, a user name, an id that is the address.
    const all = (attributes: unknown): string[] => {
      const { users, weakUsers } = vouchedNames("m-1", attributes);
      return [...users, ...weakUsers];
    };
    const provider = "email";
    for (const attributes of [
      { email, email_confirmed_at: null, identities: [{ user_id: "m-1", provider, email }] },
      { claims: { email, email_verified: false, identities: [{ user_id: email, provider }] } },
      { email, identities: [{ provider, email, identity_data: { email, email_verified: false } }] },
      { email, email_verified: false, username: email, userId: "Ada@Shop.test" },
      { email: "ada", email_verified: false, username: "ada", userId: "ada" },
      {
        emails: [{ value: email, verified: false }],
        username: email,
        identities: [{ provider, email }],
      },
    ])
      expect(all(attributes), JSON.stringify(attributes)).toEqual(["m-1"]);
    expect(
      all({
        email,
        identities: [
          {
            provider,
            user_id: "7",
            email: "b@shop.test",
            identity_data: { email_verified: false },
          },
        ],
      }),
    ).toEqual(["m-1", email, "7"]);
    expect(
      all({ email, email_verified: true, identities: [{ provider, user_id: "7", email }] }),
    ).toEqual(["m-1", email, "7"]);
    // A Supabase user: the address was confirmed, the identity keeps the mark of the day it was made. The ids stay in any case.
    const supabase = (confirmed: string | null, identity: object = {}) => ({
      id: "s-1",
      email,
      email_confirmed_at: confirmed,
      identities: [
        {
          id: "s-1",
          user_id: "s-1",
          provider,
          identity_data: { email, email_verified: false, sub: "s-1" },
          ...identity,
        },
      ],
    });
    for (const identity of [{}, { email }]) {
      for (const user of [
        supabase("2026-09-23T10:00:00Z", identity),
        { user: supabase("2026-09-23T10:00:00Z", identity) },
      ])
        expect(all(user)).toEqual(["m-1", "s-1", email]);
      expect(all(supabase(null, identity))).toEqual(["m-1", "s-1"]);
    }
    expect(
      all({
        email,
        email_verified: "true",
        identities: [
          {
            user_id: "7",
            provider,
            email: "b@shop.test",
            identity_data: { email_verified: false },
          },
        ],
      }),
    ).toEqual(["m-1", email, "7"]);
    expect(all({ email, email_verified: true, claims: { email, email_verified: false } })).toEqual([
      "m-1",
    ]);
    const listed = [
      { emailAddress: email, verification: { status: "unverified" } },
      { emailAddress: "b@shop.test", verification: { status: "verified" } },
    ];
    expect(users({ email, emailAddresses: listed })).toEqual(["a-1", "b@shop.test"]);
    expect(users({ phone_number: "+1", phone_number_verified: "false" })).toEqual(["a-1"]);
    for (const mark of [
      { email_verified: true },
      { email_verified: "true" },
      { email_confirmed_at: "2026-01-01" },
      {},
    ])
      expect(users({ email, ...mark })).toEqual(["a-1", email]);
  });

  it("are weaker where they are given out again or counted per provider", () => {
    const { users: strong, weakUsers } = vouchedNames("a-1", {
      username: "ada",
      identities: [{ user_id: "7", provider: "x" }],
    });
    expect([[...strong], [...weakUsers].sort()]).toEqual([["a-1"], ["7", "ada"]]);
  });

  it("name workspaces under the usual words, as text, lists or objects", () => {
    const { workspaces } = vouchedNames("a-1", {
      workspaceId: "north",
      organizations: [{ id: "o-1" }, "o-2"],
      claims: { tenant_id: "t" },
      user: { tid: "d" },
      room: "r",
    });
    expect([...workspaces].sort()).toEqual(["d", "north", "o-1", "o-2", "t"]);
  });
});

describe("what the owner is told", () => {
  const caller = (id: string, others: number, starts = others) => ({
    caller: `user:${id}`,
    others,
    named: others,
    most: Math.min(others, 1),
    starts,
    since: at(3),
  });
  const facts = (more: Partial<NameFacts>): NameFacts => ({
    state: "checked",
    callers: [],
    oldestAt: at(3),
    isVouched: false,
    sharedSessions: 0,
    ...more,
  });

  it("counts the people whose name the sign-in does not return, and says who will be refused, until the sign-in returns one", () => {
    const callers = [caller("a-1", 1), caller("b-2", 1), caller("c-3", 0, 4)];
    const [line, ...rest] = nameNotices(facts({ callers }));
    expect(rest).toEqual([]);
    for (const words of [
      "2 of 3 signed-in people",
      "New people like them",
      "last here before 2026-01-03",
      "refused with 403",
      "attributes: { email }",
    ])
      expect(line).toContain(words);
    expect(nameNotices(facts({ callers, isVouched: true }))).toEqual([]);
  });

  it("names each caller that ran for others, with how many and both settings, until the project has said", () => {
    const lines = nameNotices(facts({ callers: [caller("shop", 40), caller("bot", 12)] }));
    expect(lines).toHaveLength(2);
    for (const words of [
      '"shop" has run for 40 people',
      "since 2026-01-03",
      'principal.id === "shop" ? { allow: true, actsForUsers: true }',
      '"actsForUsers": false',
      "Never for a key that a browser holds",
      "From 2.0",
    ])
      expect(lines[0]).toContain(words);
    expect(nameNotices(facts({ callers: [{ ...caller("shop", 40), isSettled: true }] }))).toEqual(
      [],
    );
    const many = Array.from({ length: 9 }, (_, index) => caller(`bot-${index}`, 12));
    expect(nameNotices(facts({ callers: many })).at(-1)).toContain("4 more callers");
    expect(nameNotices(facts({ callers: many }), { isComplete: true })).toHaveLength(9);
  });

  it("names each caller that is close to a program, with what will be refused and the line for it, until its handler has spoken", () => {
    const [counted, near, ...rest] = nameNotices(facts({ callers: [caller("bot", 2)] }));
    expect(rest).toEqual([]);
    expect(counted).toContain("1 of 1 signed-in person was");
    for (const words of [
      '"bot" has run under 2 names',
      "counts as one person",
      "refused with 403",
      'principal.id === "bot" ? { allow: true, actsForUsers: true }',
    ])
      expect(near).toContain(words);
    expect(
      nameNotices(facts({ callers: [{ ...caller("bot", 2), isSettled: true }], isVouched: true })),
    ).toEqual([]);
    // A person with a second name is no matter for every start; omega doctor names them.
    const ann = facts({
      callers: [{ ...caller("ann", 2), named: 100, most: 90, starts: 100 }],
      isVouched: true,
    });
    expect(nameNotices(ann)).toEqual([]);
    expect(nameNotices(ann, { isComplete: true })[0]).toContain('"ann" has run under 2 names');
  });

  it("says that nothing is checked on a store that does not last, that a table is gone, and that sessions were shared", () => {
    expect(nameNotices(facts({ state: "open" }))[0]).toContain("does not check whom");
    expect(nameNotices(facts({ state: "lost" }))[0]).toContain("is gone from this store");
    expect(nameNotices(facts({ callers: [caller("a-1", 0, 1)], sharedSessions: 2 }))[0]).toContain(
      "2 sessions were used by more than one",
    );
  });

  it("says the same of a store that no version has checked yet", () => {
    const runs = [
      run("1", { userId: "ada@shop.test", at: at(3) }),
      run("2", { userId: "b-2", at: at(4) }),
    ];
    const [line] = nameNotices(factsOf(runs, [start("1", "user:a-1"), start("2", "user:b-2")]));
    expect(line).toContain("1 of 2 signed-in people");
    expect(line).toContain("2026-01-03");
  });
});
