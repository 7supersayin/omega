import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentSpec, Message } from "@omega/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ReplacedMessages } from "./replaced-message.js";
import {
  adoptSavedTranscript,
  persistTranscript,
  resolveSessionRecord,
  restoreTranscript,
} from "./session-controls.js";
import { ChatSessionStoreV2 } from "./session-store-v2.js";

const AGENT = { id: "omega-chat", name: "Omega", instructions: "", tools: [] };

const turn = (text: string): Message[] => [
  { role: "user", content: text },
  { role: "assistant", content: `About ${text}.` },
];
const words = (history: readonly Message[]): readonly unknown[] =>
  history.filter(({ role }) => role === "user").map(({ content }) => content);

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "omega-replaced-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** One window on the chat, as it opens it from the disk. */
async function openWindow() {
  const file = path.join(root, "chat-sessions.json");
  const store = new ChatSessionStoreV2(file, { notify: () => undefined });
  const { id } = await resolveSessionRecord(store, AGENT as unknown as AgentSpec, "mine", "p");
  const record = (await store.get(id))!;
  const history = restoreTranscript(record);
  adoptSavedTranscript(store, record, history);
  const replaced = new ReplacedMessages({
    history: () => history,
    saved: () => ({ store, recordId: id }),
    messages: () =>
      history.flatMap((message, index) => (message.role === "user" ? [{ message, index }] : [])),
  });
  const save = async () => (await persistTranscript(store, id, history)).saved;
  return {
    history,
    replaced,
    save,
    say: async (text: string) => {
      history.push(...turn(text));
      await save();
    },
    /** Esc twice at the last message, and `text` in its place. */
    sayInstead: async (text: string) => {
      const at = history.map(({ role }) => role).lastIndexOf("user");
      await replaced.keep(words(history).length - 1, history.slice(at));
      history.splice(at);
      history.push(...turn(text)); // saved with the next one, so the chat on the disk never lacks both
      await save();
    },
    back: async (nth = 0) => await replaced.bringBack(nth, save),
    remove: async () => {
      const deletedAt = new Date().toISOString();
      history.splice(0);
      await persistTranscript(store, id, [], undefined, { replace: true, deletedAt });
    },
    onDisk: async () => await readFile(store.chatFile(id).file, "utf8"),
  };
}

it("a replaced message comes back with its answer, and what stood there is kept, to and fro", async () => {
  const chat = await openWindow();
  await chat.say("a page");
  await chat.say("blue");
  expect(chat.replaced.words()).toEqual([]);
  await chat.sayInstead("red");
  await chat.say("and bigger");
  expect(chat.replaced.words()).toEqual(["blue"]);
  expect(await chat.back()).toEqual({ back: "blue", out: "red" });
  expect(chat.history).toEqual([...turn("a page"), ...turn("blue")]);
  expect(await chat.back()).toEqual({ back: "red", out: "blue" });
  expect(chat.history).toEqual([...turn("a page"), ...turn("red"), ...turn("and bigger")]);
});

it("all of them are there again after the chat was closed, also the first message of a chat", async () => {
  const before = await openWindow();
  await before.say("blue");
  await before.sayInstead("red");
  await before.sayInstead("green");
  const chat = await openWindow();
  expect(words(chat.history)).toEqual(["green"]);
  expect(chat.replaced.words()).toEqual(["red", "blue"]);
  expect(await chat.back(1)).toEqual({ back: "blue", out: "green" });
  expect(chat.history).toEqual(turn("blue"));
  const later = await openWindow();
  expect(words(later.history)).toEqual(["blue"]);
  expect(later.replaced.words()).toEqual(["green", "red"]);
});

it("the message that another window still had is kept too, and can come back when the chat is opened again", async () => {
  const one = await openWindow();
  await one.say("a page");
  await one.say("blue");
  const other = await openWindow();
  await one.sayInstead("red");
  await other.say("and bigger");
  expect(words(other.history)).toEqual(["a page", "blue", "and bigger"]);
  expect(other.replaced.words()).toEqual([]); // it stands there still
  const later = await openWindow();
  expect(words(later.history)).toEqual(["a page", "red", "and bigger"]);
  expect(later.replaced.words()).toEqual(["blue"]);
  expect(await later.back()).toEqual({ back: "blue", out: "red" });
  expect(words(later.history)).toEqual(["a page", "blue"]);
});

it("offers nothing where the chat before that place is another one, and changes nothing when it cannot be saved", async () => {
  const chat = await openWindow();
  await chat.say("a page");
  await chat.say("blue");
  await chat.sayInstead("red");
  const whole = [...chat.history];
  expect(await chat.replaced.bringBack(0, async () => false)).toBe("not saved");
  expect(chat.history).toEqual(whole);
  expect(chat.replaced.words()).toEqual(["blue"]);
  chat.history.splice(0, chat.history.length, ...turn("a summary"));
  expect(chat.replaced.words()).toEqual([]);
  expect(await chat.back()).toBe("changed");
  chat.history.splice(0);
  expect(chat.replaced.words()).toEqual([]);
});

it("stands there once when the window was killed before the new message was saved", async () => {
  const killed = await openWindow();
  await killed.say("a page");
  await killed.say("blue");
  await killed.replaced.keep(1, killed.history.slice(2)); // and nothing after it
  const chat = await openWindow();
  expect(words(chat.history)).toEqual(["a page", "blue"]);
  expect(chat.replaced.words()).toEqual([]); // it stands in the chat
  await chat.sayInstead("red");
  expect(chat.replaced.words()).toEqual(["blue"]);
});

it("goes with a deleted chat, from the disk too, in every window", async () => {
  const chat = await openWindow();
  await chat.say("a page");
  await chat.say("a quokka");
  await chat.sayInstead("red");
  const other = await openWindow();
  expect(await chat.onDisk()).toContain("quokka");
  await chat.remove();
  expect(await chat.onDisk()).not.toContain("quokka");
  expect(chat.replaced.words()).toEqual([]);
  await other.say("still here");
  expect(await chat.onDisk()).not.toContain("quokka");
  expect((await openWindow()).replaced.words()).toEqual([]);
});
