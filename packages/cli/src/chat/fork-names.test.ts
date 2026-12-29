/** `/fork` takes a name as people write one. What it did with one word, with a turn and with both stays. */
import { type AgentSpec, InMemoryDurableRunStore, type Message } from "@omega/core";
import { expect, it } from "vitest";
import {
  CHAT_SESSION_METADATA_KEY,
  CHAT_TRANSCRIPT_METADATA_KEY,
  listChatSessionSummaries,
} from "./session-controls.js";
import { createSessionLifecycleSlashCommands } from "./session-lifecycle-surface.js";

const AGENT = { id: "omega-chat", name: "Omega", instructions: "" } as AgentSpec;

async function fork(line: string) {
  const store = new InMemoryDurableRunStore();
  const history: Message[] = [1, 2, 3].flatMap((turn): Message[] => [
    { role: "user", content: `question ${turn}` },
    { role: "assistant", content: `answer ${turn}` },
  ]);
  const record = await store.create({
    agent: AGENT,
    input: { input: "", sessionId: "now", workspaceId: "p" },
    metadata: {
      [CHAT_SESSION_METADATA_KEY]: "now",
      [CHAT_TRANSCRIPT_METADATA_KEY]: history as never,
      projectId: "p",
    },
  });
  let out = "";
  const options = {
    io: { stdout: { write: (text: string) => ((out += text), true) } },
    json: false,
    sessionStore: store,
    agent: AGENT,
    sessionId: "now",
    projectId: "p",
    workspaceRoot: "/workspace",
    sessionRecordId: record.id,
    history,
    afterArchive: async () => undefined,
    afterDelete: async () => undefined,
    afterResume: async () => undefined,
  };
  const commands = createSessionLifecycleSlashCommands(
    options as unknown as Parameters<typeof createSessionLifecycleSlashCommands>[0],
  );
  const command = commands.find((one) => one.match?.(line) === true)!;
  await command.run(line, {} as never);
  const made = (await listChatSessionSummaries(store, "p", "now")).find(({ id }) => id !== "now");
  return { out, id: made?.id, title: made?.title, turns: made?.turns };
}

it("keeps a name with blanks as it was typed, and says what happened", async () => {
  const { out, id, title, turns } = await fork("/fork second try");
  expect({ id, title, turns }).toEqual({ id: "second-try", title: "second try", turns: 3 });
  expect(out).toContain(
    'This chat goes on here as "second try", with the 3 messages so far. The other one stays as it is.',
  );
  expect(out).toContain("omega chat --session second-try");
  expect(out).not.toMatch(/lineage|turn\(s\)|switched/u);
});

it("takes a number at the end as the turn, but not one in quotation marks", async () => {
  expect(await fork("/fork second try 2")).toMatchObject({ title: "second try", turns: 2 });
  expect(await fork("/fork branch 2")).toMatchObject({ id: "branch", turns: 2 });
  expect(await fork("/fork 1")).toMatchObject({ turns: 1 });
  expect(await fork('/fork "part 2"')).toMatchObject({ title: "part 2", turns: 3 });
  expect((await fork("/fork")).out).toContain("goes on here as one of its own");
});

it("still refuses a turn that is not there, and an option that it does not have", async () => {
  for (const line of ["/fork branch 9", "/fork branch 0", "/fork --turn 2"]) {
    const { out, id } = await fork(line);
    expect(id).toBeUndefined();
    expect(out).toContain("/fork [name] [turn]");
  }
});
