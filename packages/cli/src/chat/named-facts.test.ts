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
const takenBy = (asked: string, texts: readonly string[] = FACTS, isByModel = false): string[] =>
  namedFacts(records(texts), asked, isByModel).taken.map(({ content }) => content);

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

  it("takes five at most, and a fact with exactly the asked text alone", () => {
    const many = Array.from({ length: 13 }, (_, at) => `I like tea number ${at}`);
    const { taken, more } = namedFacts(records([...many, "I like tea"]), "like tea");
    expect(taken).toHaveLength(5);
    expect(more).toBe(9);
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
    for (const isByModel of [true, false]) expect(takenBy(asked, list, isByModel)).toEqual([asked]);
  });

  it("“the user's” in the words of a model is “my”, also for the exact fact", () => {
    const list = [
      "My daughter is allergic to nuts",
      "My daughter is allergic to nuts and to penicillin",
    ];
    for (const isByModel of [true, false])
      expect(takenBy("The user's daughter is allergic to nuts", list, isByModel)).toEqual([
        list[0],
      ]);
  });

  it.each([
    ["I like fish", "I do not like fish"],
    ["I like fish", "I don’t like fish, I like meat"],
    ["deploy on Friday", "Never deploy on Friday"],
    ["Ich mag Fisch", "Ich mag keinen Fisch"],
    ["Fisch essen", "Fisch essen wir nicht"],
    ["Ich esse mit Milch", "Ich esse nichts mit Milch"],
  ])("in the words of a model “%s” is not “%s”", (asked, opposite) => {
    expect(takenBy(asked, [opposite], true)).toEqual([]);
    expect(takenBy(opposite, [opposite, asked], true)).toEqual([opposite]);
    expect(takenBy(asked, [opposite, asked])).toEqual([asked]);
    expect(namedFacts(records([opposite]), asked, true).others).toBe(1);
  });

  it.each([
    ["10.0.0.1", "The router is 10.0.0.1", ["The backup is 10.1.0.0", "The printer is 110.0.0.1"]],
    ["version 1.14.3", "The shop runs version 1.14.3.", ["They run version 3.14.1"]],
    ["2027-03-04", "The party is on 2027-03-04", ["The party is on 2027-04-03"]],
    ["/var/log/app", "Logs are in /var/log/app", ["Logs are in /app/var/log"]],
    ["ORD-1182", "My order is ORD-1182", ["Order 1182 of ORD is open", "My order is ORD-11820"]],
    ["heron-four", "Staging is heron-four", ["Heron has four legs"]],
  ])("what has a mark inside is one word: %s", (asked, fact, others) => {
    for (const isByModel of [true, false])
      expect(takenBy(asked, [fact, ...others], isByModel)).toEqual([fact]);
  });

  it("a word is a whole word", () => {
    for (const isByModel of [true, false]) {
      expect(takenBy("new", ["I read the news at six", "my new car is red"], isByModel)).toEqual([
        "my new car is red",
      ]);
      expect(takenBy("Han", ["Hans is my boss"], isByModel)).toEqual([]);
      expect(
        takenBy("Hund", ["Mein Hundekorb ist blau", "Unsere Hunde bellen"], isByModel),
      ).toEqual([]);
    }
  });

  it("the words of a model name a fact in their order only", () => {
    expect(takenBy("Mia owes Paul 20 euros", ["Paul owes Mia 20 euros since May"], true)).toEqual(
      [],
    );
    expect(takenBy("Mia owes Paul", ["Mia owes Paul 20 euros since May"], true)).toHaveLength(1);
    expect(takenBy("dogs two", ["I have two dogs"], true)).toEqual([]);
    expect(takenBy("dogs two", ["I have two dogs"])).toHaveLength(1);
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
    expect(hasAskedWords("I do not like fish", "I like fish")).toBe(false);
  });

  it("counts the others that have some of the words, and not those that only have “my” or “is”", () => {
    const list = ["my dog is called Bello", "my cat is called Mia", "my car is red", "a dog barks"];
    expect(namedFacts(records(list), "my dog is called Bello")).toMatchObject({
      more: 0,
      others: 2,
    });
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
  const forget = async (query: string) => {
    const tools = createChatMemoryTools({
      ...{ memory: store, workspaceId: "shop", agentId: "omega-chat", getSessionId: () => "s-1" },
    });
    const tool = tools.find(({ name }) => name === "forget")!;
    return (await tool.execute({ query } as never, {} as never)) as unknown as {
      readonly forgotten: number;
      readonly erased?: readonly string[];
      readonly note: string;
    };
  };

  it.each([
    ["my dog is called Bello", "my dog is called Bello"],
    ['"my dog is called Bello"', "my dog is called Bello"],
    ["Mein Arzt ist Dr. Klee", "Mein Arzt ist Dr. Klee"],
    ["Miete", "Die Miete ist am Dritten fällig"],
  ])("takes for “%s” only that fact, and says its text", async (query, fact) => {
    await save(...FACTS);
    expect(await forget(query)).toMatchObject({ ok: true, forgotten: 1, erased: [fact] });
    expect(await gone()).toEqual([fact]);
  });

  it.each(["the name of my dog", "der Name von meinem Arzt", "user", "conversation"])(
    "takes nothing for “%s”, and says so",
    async (query) => {
      await save(...FACTS);
      const answer = await forget(query);
      expect(await gone()).toEqual([]);
      expect(answer).toMatchObject({ forgotten: 0 });
      expect(answer.note).toContain("Nothing was erased: no saved fact has all of these words.");
    },
  );

  it("takes a fact by its id, and says how many others are like it", async () => {
    await save("I like tea", "I like tea with milk", "I like tea at night", "I do not like tea");
    const { id } = (await listProjectMemoryRecords(store, CHAT)).find(
      ({ content }) => content === "I like tea with milk",
    )!;
    await forget(id);
    expect((await left()).sort()).toEqual([
      "I do not like tea",
      "I like tea",
      "I like tea at night",
    ]);
    const answer = await forget("I like tea");
    expect(answer.erased).toEqual(["I like tea"]);
    expect(answer.note).toMatch(
      /[^.]\. 1 more saved fact has all of these words and is still stored\./u,
    );
    expect(answer.note).toContain("1 other saved fact has some of these words and stays.");
    expect((await left()).sort()).toEqual(["I do not like tea", "I like tea at night"]);
  });

  it("takes five at most, and says how many more there are", async () => {
    await save(...Array.from({ length: 8 }, (_, at) => `tea number ${at}`));
    const answer = await forget("tea");
    expect(answer.forgotten).toBe(5);
    expect(answer.note).toContain(
      "3 more saved facts have all of these words and are still stored.",
    );
    expect(await left()).toHaveLength(3);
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
    for (const still of [7, 2, 0]) {
      await type("/forget I like tea --yes");
      expect(await left()).toHaveLength(still);
    }
  });

  it.each(["the name of my dog", "der Name von meinem Arzt", "user", "conversation", "ist"])(
    "--yes takes nothing for “%s”",
    async (words) => {
      await save(...FACTS);
      expect(await type(`/forget ${words} --yes`)).toContain("Nothing matching");
      expect(await gone()).toEqual([]);
    },
  );

  it("says of others with some of the words also when nothing went", async () => {
    await save(...FACTS);
    expect(await type("/forget the name of my dog --yes")).toContain(
      "3 other saved facts have some of these words and stay.",
    );
    expect((await forgetUserFactsReport(store, "pet", CHAT)).leftLines).toBeUndefined();
  });
});
