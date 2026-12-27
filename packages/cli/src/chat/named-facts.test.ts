// A request to forget takes the facts that were named and no other one: by the words, with the model's `forget` tool, and with `/forget` of
// the line chat, on a real memory file. Made-up facts in English and German, no model.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FileMemoryStore, type MemoryRecord } from "@omega/core";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { withChatUserMemory } from "./chat-user-memory.js";
import {
  forgetUserFactsReport,
  listProjectMemoryRecords,
  rememberVerifiedUserFact,
} from "./memory-operator.js";
import { createChatMemoryTools } from "./memory-tools.js";
import { createMemoryTransparencySlashCommand } from "./memory-transparency-surface.js";
import { hasAskedWords, namedFacts } from "./named-facts.js";

const CHAT = { projectId: "shop", sessionId: "s-1", agentId: "omega-chat" };
const FACTS = [
  "my dog is called Bello",
  "my sister lives in Porto",
  "Anna is the designer",
  "my car is red",
  "the wifi name is heron",
  "The user's name is Ada",
  "Mein Fahrrad ist blau",
  "Mein Arzt ist Dr. Klee",
  "Die Miete ist am Dritten fällig",
];
const records = (texts: readonly string[]): MemoryRecord[] =>
  texts.map((content, at) => ({
    ...{ id: `mem_${at}`, scope: "workspace", content, tags: ["user-fact", "conversation"] },
    ...{ importance: 0.9, createdAt: "", updatedAt: "" },
  })) as MemoryRecord[];
const takenBy = (asked: string, texts: readonly string[] = FACTS): string[] =>
  namedFacts(records(texts), asked).taken.map(({ content }) => content);

describe("the words that name a fact", () => {
  it.each([
    ["my dog is called Bello", "my dog is called Bello"],
    ["MY DOG", "my dog is called Bello"],
    ['"my dog is called Bello"', "my dog is called Bello"],
    ["„Mein Arzt ist Dr. Klee“", "Mein Arzt ist Dr. Klee"],
    ["user's dog", "my dog is called Bello"],
    ["my name", "The user's name is Ada"],
    ["the user's name", "The user's name is Ada"],
    ["mein Fahrrad", "Mein Fahrrad ist blau"],
    ["Mein Arzt ist Dr. Klee.", "Mein Arzt ist Dr. Klee"],
    ["die Miete", "Die Miete ist am Dritten fällig"],
    ["fällig", "Die Miete ist am Dritten fällig"],
    ["mem_3", "my car is red"],
  ])("%s", (asked, fact) => {
    expect(takenBy(asked)).toEqual([fact]);
  });

  it.each([
    ...[
      "the name of my dog",
      "my dog is called Rex",
      "der Name von meinem Arzt",
      "mein Arzt Klee ist weg",
    ],
    ...["my", "is", "the", "my is", "mein", "ist", "Mein ist", "die", "a", "?", ""],
    ...["user", "the user", "user-fact", "conversation", "fact", "port", "wif"],
  ])("“%s” names nothing", (asked) => {
    expect(takenBy(asked)).toEqual([]);
  });

  it("takes all that have the words, and a fact with exactly the asked text alone", () => {
    const many = Array.from({ length: 13 }, (_, at) => `I like tea number ${at}`);
    expect(takenBy("like tea", [...many, "I like tea"])).toHaveLength(14);
    for (const asked of ["I like tea", '"i like  TEA."', "‚I like tea‘"])
      expect(takenBy(asked, [...many, "I like tea"])).toEqual(["I like tea"]);
  });

  it.each([
    ["I like tea", ["I like tea", "I like tea with milk", "In the office I like black tea"]],
    [
      "My daughter is allergic to nuts",
      ["My daughter is allergic to nuts", "My daughter is allergic to nuts and to penicillin"],
    ],
    ["Ich mag Tee", ["Ich mag Tee", "Ich mag Tee mit Milch"]],
  ])("the exact fact goes alone: %s", (asked, list) => {
    expect(takenBy(asked, list)).toEqual([asked]);
  });

  it("“the user's” is “my”, also for the exact fact", () => {
    const list = [
      "My daughter is allergic to nuts",
      "My daughter is allergic to nuts and to penicillin",
    ];
    expect(takenBy("The user's daughter is allergic to nuts", list)).toEqual([list[0]]);
  });

  it.each([
    ["I like fish", "I do not like fish"],
    ["I like fish", "I don’t like fish, I like meat"],
    ["deploy on Friday", "Never deploy on Friday"],
    ["Ich mag Fisch", "Ich mag keinen Fisch"],
    ["Fisch essen", "Fisch essen wir nicht"],
    ["Ich esse mit Milch", "Ich esse nichts mit Milch"],
  ])("beside its opposite each goes alone: “%s” and “%s”", (asked, opposite) => {
    expect(takenBy(asked, [opposite, asked])).toEqual([asked]);
    expect(takenBy(opposite, [opposite, asked])).toEqual([opposite]);
  });

  it.each([
    ["10.0.0.1", "The router is 10.0.0.1", ["The backup is 10.1.0.0", "The printer is 110.0.0.1"]],
    ["version 1.14.3", "The shop runs version 1.14.3.", ["They run version 3.14.1"]],
    ["2027-03-04", "The party is on 2027-03-04", ["The party is on 2027-04-03"]],
    ["/var/log/app", "Logs are in /var/log/app", ["Logs are in /app/var/log"]],
    ["ORD-1182", "My order is ORD-1182", ["Order 1182 of ORD is open", "My order is ORD-11820"]],
    ["heron-four", "Staging is heron-four", ["Heron has four legs"]],
  ])("what has a mark inside is one word: %s", (asked, fact, others) => {
    expect(takenBy(asked, [fact, ...others])).toEqual([fact]);
  });

  it("a word is a whole word", () => {
    expect(takenBy("new", ["I read the news at six", "my new car is red"])).toEqual([
      "my new car is red",
    ]);
    expect(takenBy("Han", ["Hans is my boss"])).toEqual([]);
    expect(takenBy("Hund", ["Mein Hundekorb ist blau", "Unsere Hunde bellen"])).toEqual([]);
    expect(takenBy("apple box", ["Apple boxes are in the cellar"])).toEqual([]);
    expect(namedFacts(records(["Apple boxes are in the cellar"]), "apple box").others).toBe(1);
  });

  it("the words may stand in any order", () => {
    expect(takenBy("dogs two", ["I have two dogs"])).toHaveLength(1);
  });

  it.each([
    ["the opposite end of a scale", "blood type B-", "The blood type is B+"],
    ["a letter and no sign", "I work with C", "I work with C#"],
    ["two signs", "I work with C#", "I work with C++"],
    ["a minus sign", "the freezer is at 7 degrees", "The freezer is at -7 degrees"],
    ["a currency", "the budget is €300", "The budget is $300"],
    ["a decimal point", "version 21", "The app runs version 2.1"],
    ["a part of a number", "version 2", "The app runs version 2.1"],
    ["a picture", "the mascot is 🐼", "The mascot is 🐨"],
    ["more and less", "a > b", "a < b"],
    ["a date inside another date", "1月8日", "11月8日的会议在南京。"],
    ["whose it is", "my boat", "Omar's boat is called Heron"],
    ["another plan", "plan A budget", "Plan B budget is 90000 euros"],
    ["another plan, asked with “the”", "the budget of plan A", "The budget of plan B is 90000"],
    ["a small word of another language", "Brief an Anna", "Der Brief von Anna liegt hier"],
  ])("what says something else is not named: %s", (_what, asked, fact) => {
    expect(takenBy(asked, [fact])).toEqual([]);
  });

  it.each([
    ["C#", "I work with C#."],
    ["B-", "The blood type is B-."],
    ["-7", "The freezer is at -7 degrees"],
    ["budget 300", "The budget is $300."],
    ["rent 500 €", "The rent is 500€"],
    ["sale 20", "The sale is 20% off"],
    ["heron", "Staging is heron-four"],
    ["1月8日 会议", "1月8日在南京有会议。"],
    ["iphone 密码", "我的iPhone密码是蓝色的。"],
    ["the colour of the car", "The car has a red colour"],
  ])("“%s” names “%s”", (asked, fact) => {
    expect(takenBy(asked, [fact])).toEqual([fact]);
  });

  it.each([
    ["about my sister", ["My sister is called Ada."]],
    ["everything about the shop", ["The shop opens at 9."]],
    ["that I like tea", ["I like tea"]],
    ["that my sister is called Ada", ["My sister is called Ada."]],
    ["that one", []],
    ["about", []],
    ["about it", []],
    ["about her", []],
    ["about you", []],
    ["anything about us", []],
    ["a book about tea", []],
  ])("“about” and “that” before it are no part of it: %s", (asked, taken) => {
    const facts = [
      "I like tea",
      "I like green tea",
      "My sister is called Ada.",
      "The shop opens at 9.",
      "The key is in the one red box",
      "I like her",
      "You can call me Ben",
      "They pay us on Friday",
    ];
    expect(takenBy(asked, facts)).toEqual(taken);
  });

  it("“about” and “that” count where a fact has them", () => {
    const facts = [
      "Ada wrote a book about bees",
      "The bees are in the garden",
      "That door is locked",
      "The door is locked",
    ];
    expect(takenBy("about bees", facts)).toEqual(["Ada wrote a book about bees"]);
    expect(takenBy("That door is locked", facts)).toEqual(["That door is locked"]);
  });

  it("an address goes on behind a dot, and a sentence ends there", () => {
    const facts = [
      "Write to ana@post.com.au",
      "Ana reads ana@post.com. Bea does not.",
      "The log is /var/app.log",
    ];
    expect(takenBy("ana@post.com", facts)).toEqual(["Ana reads ana@post.com. Bea does not."]);
    expect(takenBy("/var/app.log", facts)).toEqual(["The log is /var/app.log"]);
  });

  it("finds a word however its letters are stored", () => {
    expect(takenBy("caf\u00e9", ["the cafe\u0301 opens at 8"])).toEqual([
      "the cafe\u0301 opens at 8",
    ]);
  });

  it("what memory kept of a message has the words, too, without “the” and “our”", () => {
    const kept = "Please remember that our staging server is called heron-four.";
    expect(hasAskedWords(kept, "The staging server is called heron-four")).toBe(true);
    expect(hasAskedWords(kept, "The staging server is called otter-two")).toBe(false);
    expect(hasAskedWords(kept, "is")).toBe(false);
  });

  it("one sign of a script of syllables names nothing, and a whole word does", () => {
    expect(takenBy("は", ["私は東京に住んでいます"])).toEqual([]);
    expect(takenBy("東京", ["私は東京に住んでいます"])).toHaveLength(1);
  });

  it.each([
    [
      "the name of my dog",
      ["my dog is called Bello", "The user's name is Ada", "the wifi name is heron"],
    ],
    [
      "der Name von meinem Arzt",
      ["the wifi name is heron", "The user's name is Ada", "Mein Arzt ist Dr. Klee"],
    ],
    ["wif", ["the wifi name is heron"]],
    ["my passport", []],
  ])("knows the closest where none has all the words: %s", (asked, close) => {
    const { taken, closest } = namedFacts(records(FACTS), asked);
    expect(taken).toEqual([]);
    expect(closest.map(({ content }) => content)).toEqual(close);
  });

  it("the more of the words, the closer; and beside a named fact nothing is close", () => {
    const list = ["the blue car", "my dog is blue", "blue dog of Ana", "a red bike"];
    const { closest } = namedFacts(records(list), "blue dog toy of Tom");
    expect(closest.map(({ content }) => content)).toEqual(["my dog is blue", "blue dog of Ana"]);
    expect(namedFacts(records(list), "blue dog").closest).toEqual([]);
    const equal = namedFacts(
      records(["the wifi name is heron", "my dog is called Bello"]),
      "the name of my dog",
    );
    expect(equal.closest.map(({ content }) => content)).toEqual([
      "my dog is called Bello",
      "the wifi name is heron",
    ]);
    expect(
      namedFacts(records(["Apple boxes are in the cellar"]), "apple box").closest,
    ).toHaveLength(1);
  });

  it("counts the others that have some of the words, and not those that only have “my” or “is”", () => {
    const list = ["my dog is called Bello", "my cat is called Mia", "my car is red", "a dog barks"];
    expect(namedFacts(records(list), "my dog is called Bello").others).toBe(2);
    expect(takenBy("狗", ["我的狗叫贝洛", "我住在上海"])).toEqual(["我的狗叫贝洛"]);
  });
});

let store: FileMemoryStore;
beforeEach(() => {
  const root = mkdtempSync(path.join(tmpdir(), "omega-named-facts-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  store = withChatUserMemory(
    new FileMemoryStore(path.join(root, "memory.json")),
    undefined,
  ) as FileMemoryStore;
});
const save = async (...facts: readonly string[]): Promise<void> => {
  for (const fact of facts) await rememberVerifiedUserFact(store, fact, CHAT, "test");
};
const left = async (): Promise<string[]> =>
  (await listProjectMemoryRecords(store, CHAT)).map(({ content }) => content);
const gone = async (facts: readonly string[] = FACTS): Promise<string[]> => {
  const now = new Set(await left());
  return facts.filter((fact) => !now.has(fact));
};

describe("the model's forget tool", () => {
  interface Answer {
    readonly forgotten: number;
    readonly erased?: readonly string[];
    readonly closest?: readonly { readonly id: string; readonly text: string }[];
  }
  const tool = () => {
    const tools = createChatMemoryTools({
      ...{ memory: store, workspaceId: "shop", agentId: "omega-chat", getSessionId: () => "s-1" },
    });
    const forget = tools.find(({ name }) => name === "forget")!;
    return async (input: object): Promise<Answer> =>
      (await forget.execute(input as never, {} as never)) as unknown as Answer;
  };

  it.each([
    ["my dog is called Bello", "my dog is called Bello"],
    ['"my dog is called Bello"', "my dog is called Bello"],
    ["„Mein Arzt ist Dr. Klee.“", "Mein Arzt ist Dr. Klee"],
  ])("takes the fact whose text it repeats, and says it: %s", async (query, fact) => {
    await save(...FACTS);
    expect(await tool()({ query })).toMatchObject({ ok: true, forgotten: 1, erased: [fact] });
    expect(await gone()).toEqual([fact]);
  });

  it.each([
    ["Miete", "Die Miete ist am Dritten fällig"],
    ["the user's dog", "my dog is called Bello"],
  ])("offers what “%s” names first, and takes it by its id", async (query, fact) => {
    for (const how of ["ids", "query"]) {
      await save(...FACTS);
      const forget = tool();
      const { forgotten, closest } = await forget({ query });
      expect([forgotten, await gone()]).toEqual([0, []]);
      expect(closest?.[0]?.text).toBe(fact);
      const id = closest![0]!.id;
      const answer = await forget(how === "ids" ? { ids: [id] } : { query: ` ${id} ` });
      expect(answer).toMatchObject({ ok: true, forgotten: 1, erased: [fact] });
      expect(await gone()).toEqual([fact]);
    }
  });

  it.each(["the name of my dog", "der Name von meinem Arzt", "user", "conversation", "tea"])(
    "takes nothing for “%s”",
    async (query) => {
      const facts = [...FACTS, "I like tea", "I like tea with milk"];
      await save(...facts);
      expect(await tool()({ query })).toMatchObject({ forgotten: 0 });
      expect(await gone(facts)).toEqual([]);
    },
  );

  it("takes no memory for an id that this chat was not shown", async () => {
    await save(...FACTS);
    const [first] = await listProjectMemoryRecords(store, CHAT);
    for (const input of [{ ids: [first!.id] }, { query: first!.id }])
      expect(await tool()(input)).toMatchObject({ forgotten: 0 });
    expect(await gone()).toEqual([]);
  });
});

describe("/forget in the line chat", () => {
  const type = async (line: string): Promise<string> => {
    let text = "";
    const command = createMemoryTransparencySlashCommand({
      io: { stdout: { write: (part: string) => ((text += part), true) } } as never,
      ...{ json: false, memory: store, ...CHAT },
    });
    await command.run(line, undefined as never);
    return text;
  };

  it("--yes takes what is named, and says how many others have some of the words", async () => {
    await save(...FACTS, "my cat is called Mia");
    const says = await type("/forget my dog is called Bello --yes");
    expect(await gone([...FACTS, "my cat is called Mia"])).toEqual(["my dog is called Bello"]);
    expect(says).toContain("• my dog is called Bello verified");
    expect(says).toContain("1 other saved fact has some of these words and stays.");
  });

  it("--yes takes the exact fact alone, and says that there are more with its words", async () => {
    await save("I like tea", ...Array.from({ length: 12 }, (_, at) => `I like tea number ${at}`));
    const says = await type("/forget I like tea --yes");
    expect(await left()).toHaveLength(12);
    expect(await left()).not.toContain("I like tea");
    expect(says).toContain("• I like tea ");
    expect(says).toContain("12 more memories have the same words and are still stored.");
    expect(says).toContain("• I like tea gone; another saved fact has its words, too");
    await type("/forget I like tea --yes");
    expect(await left()).toEqual([]);
  });

  it.each(["my passport", "user", "conversation", "ist"])(
    "--yes takes nothing for “%s”",
    async (words) => {
      await save(...FACTS);
      expect(await type(`/forget ${words} --yes`)).toContain("Nothing matching");
      expect(await gone()).toEqual([]);
    },
  );

  it("says of others with some of the words also when nothing went", async () => {
    await save(...FACTS);
    const { leftLines } = await forgetUserFactsReport(store, "blue dog toy of Tom", CHAT);
    expect(leftLines).toEqual(["1 other saved fact has some of these words and stays."]);
    expect((await forgetUserFactsReport(store, "pet", CHAT)).leftLines).toBeUndefined();
  });
});

it.each([
  ["signs inside a word", `a${"-".repeat(100_000)}b`],
  ["signs behind the text", `a b${".".repeat(100_000)} c`],
  ["signs of a name", `a${"#".repeat(100_000)} b`],
  ["one word again and again", "tea ".repeat(25_000)],
  ["many words", Array.from({ length: 14_000 }, (_, n) => `w${n}`).join(" ")],
  ["room between two words", `the${" ".repeat(100_000)}tea`],
])("reads 100,000 signs in a moment: %s", (_what, long) => {
  const at = (content: string, id: string) =>
    ({ ...{ id, content }, tags: ["user-fact"] }) as unknown as MemoryRecord;
  const facts = [
    at(long, "long"),
    ...Array.from({ length: 200 }, (_, n) => at(`tea number ${n}`, `t${n}`)),
  ];
  const begun = performance.now();
  expect(namedFacts(facts, long).taken.map(({ id }) => id)).toContain("long");
  namedFacts(facts, "tea number 7");
  expect(performance.now() - begun).toBeLessThan(3_000);
});
