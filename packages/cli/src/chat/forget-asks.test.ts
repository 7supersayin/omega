// What `/forget` of the line chat shows, what a yes to it takes, and what an undo brings back, on a real memory file. Made-up facts, no model.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FileMemoryStore } from "@omega/core";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { withChatUserMemory } from "./chat-user-memory.js";
import {
  forgetUserFactsReport,
  listProjectMemoryRecords,
  rememberVerifiedUserFact,
} from "./memory-operator.js";
import { createMemoryTransparencySlashCommand } from "./memory-transparency-surface.js";

const CHAT = { projectId: "shop", sessionId: "s-1", agentId: "omega-chat" };
const [DOG, WIFI, CAR, TEA] = [
  "my dog is called Bello",
  "the wifi name is heron",
  "my car is blue",
  "I like tea",
] as const;
const FACTS = [DOG, WIFI, CAR, TEA];

let store: FileMemoryStore;
let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-forget-asks-"));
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
  (await listProjectMemoryRecords(store, CHAT)).map(({ content }) => content).sort();
const but = (...gone: readonly string[]): string[] =>
  FACTS.filter((fact) => !gone.includes(fact)).sort();

/** One line chat: what is typed after what. */
const open = (json = false) => {
  let text = "";
  const command = createMemoryTransparencySlashCommand({
    io: { stdout: { write: (part: string) => ((text += part), true) } } as never,
    ...{ json, memory: store, ...CHAT },
  });
  return async (line: string): Promise<string> => {
    text = "";
    await command.run(line, undefined as never);
    return text;
  };
};
describe("where no fact has all the words", () => {
  it("shows the closest, also with --yes, and only confirm takes them", async () => {
    await save(...FACTS);
    const type = open();
    const says = await type("/forget the name of my dog --yes");
    expect(says).toContain(
      "No saved fact has all of these words, so nothing was forgotten. The closest:",
    );
    expect(says).toContain(`• ${DOG}`);
    expect(says).toContain(`• ${WIFI}`);
    expect(says.indexOf(DOG)).toBeLessThan(says.indexOf(WIFI)); // the closest first, though it is older
    expect(says).not.toContain(CAR);
    expect(says).toContain("/forget confirm forgets these 2.");
    // The same line again is no yes to the list that it showed.
    expect(await type("/forget the name of my dog --yes")).toContain("so nothing was forgotten");
    expect(await left()).toEqual(but());
    await save("my dog has a name tag");
    await type("/forget confirm");
    expect(await left()).toEqual([...but(DOG, WIFI), "my dog has a name tag"].sort());
  });

  it("--json says that nothing went, and which are the closest", async () => {
    await save(...FACTS);
    const says = JSON.parse(await open(true)("/forget the name of my dog --yes")) as object;
    expect(says).toMatchObject({ count: 0, erased: [], closest: true, next: "/forget confirm" });
    expect(await left()).toEqual(but());
  });
});

describe("what was shown", () => {
  it("is what confirm takes, and --yes behind the list, and not what came later", async () => {
    for (const last of ["/forget confirm", "/forget dog --yes"]) {
      await save("the dog eats at 7");
      const type = open();
      expect(await type("/forget dog")).toContain("/forget preview — 1 match (nothing erased yet)");
      await save("the dog sleeps at 9");
      expect(await type(last)).toContain(
        "1 more saved fact has all of these words and is still stored.",
      );
      expect(await left()).toEqual(["the dog sleeps at 9"]);
      await type("/forget dog --yes");
      expect(await left()).toEqual([]);
    }
  });

  it("can be many: all of them go, and one undo brings them back", async () => {
    const teas = Array.from({ length: 13 }, (_, at) => `tea number ${at}`);
    await save(...teas);
    const type = open();
    expect(await type("/forget tea")).toContain("13 matches");
    expect(await type("/forget confirm")).toContain("forgot 13 fact(s):");
    expect(await left()).toEqual([]);
    await type("/forget undo");
    expect(await left()).toEqual([...teas].sort());
    expect(await type("/forget undo")).toContain("Nothing to undo");
  });
});

describe("/forget undo", () => {
  it("brings back the last request only", async () => {
    await save(...FACTS);
    const type = open();
    await type("/forget my dog --yes");
    await type("/forget wifi --yes");
    await type("/forget undo");
    expect(await left()).toEqual(but(DOG));
  });

  it("brings back all of a request that was typed twice", async () => {
    await save(TEA, "I like tea with milk");
    const type = open();
    await type("/forget I like tea --yes");
    await type("/forget I like tea --yes");
    expect(await left()).toEqual([]);
    await type("/forget undo");
    expect(await left()).toEqual([TEA, "I like tea with milk"]);
  });
});

it("says nothing of the facts that the person has just kept in the list, but tells of one that came later", async () => {
  await save(TEA, "tea is for Anna", "the tea stands on the shelf", "green cups");
  const teas = (await listProjectMemoryRecords(store, CHAT)).filter(({ content }) =>
    content.includes("tea"),
  );
  const [one] = teas;
  const kept = new Set(teas.slice(1).map(({ id }) => id));
  await save("tea came later");
  const { erased, leftLines } = await forgetUserFactsReport(store, "tea", CHAT, {
    ids: new Set([one!.id]),
    kept,
  });
  expect(erased.map(({ content }) => content)).toEqual([one!.content]);
  // Only the one that they have not seen.
  expect(leftLines).toEqual([
    "1 more saved fact has all of these words and is still stored. The same /forget takes it.",
  ]);
});
