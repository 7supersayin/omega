/** What the line chat does with a key in a message. No key here is a real one, and nothing goes to a model or a provider. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectVendor } from "../connect/store.js";
import { type KeyOutcome, LineKeys } from "./line-keys.js";
import type { ControlPromptOptions, ControlPromptSession } from "./terminal-io.js";
import type { ChatCommandIo } from "./types.js";

const ANTHROPIC = `sk-ant-api03-${"Fa1keMadeUp".repeat(7)}Zz-AbCdEfGh`;
const GITHUB = `ghp_${"Ma3deUpKey".repeat(4)}x9Q2`;

let home: string;
let now = 0;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-line-keys-"));
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

/** A chat whose person answers each question with the next of `answers`; one with a "!" in front comes too early. */
function chat(answers: (string | undefined)[], begun = "") {
  const keys = new LineKeys();
  const signedIn: (readonly [vendor: string, key: string, rest: string])[] = [];
  let screen = "";
  let line = begun;
  let isTaken = true;
  const session: ControlPromptSession = {
    origin: "foreground",
    signal: new AbortController().signal,
    line: { begun: () => begun, giveBack: (text) => (line += text), send: () => undefined },
    readLine: async (render) => {
      render("foreground");
      const answer = answers.shift();
      if (answer === "Ctrl-C") {
        expect(keys.stop()).toBe(true);
        return await new Promise<undefined>(() => undefined);
      }
      now += answer?.startsWith("!") === true ? 100 : 5_000;
      return answer?.replace(/^!/u, "");
    },
  };
  const io = {
    env: { HOME: home, OMEGA_HOME: path.join(home, ".omega") },
    stdout: { write: (text: string) => (screen += text) !== "" },
    withControlPrompt: async <T>(
      { signal }: ControlPromptOptions,
      run: (one: ControlPromptSession) => Promise<T>,
    ) => {
      const stopped = new Promise<undefined>((resolve) =>
        signal?.addEventListener("abort", () => resolve(undefined)),
      );
      return Promise.race([run(session), stopped]);
    },
  } as unknown as ChatCommandIo;
  const signIn = async (vendor: ConnectVendor, key: string, rest: string): Promise<boolean> => {
    signedIn.push([vendor, key, rest]);
    return isTaken;
  };
  return {
    signedIn,
    stop: () => keys.stop(),
    says: (message: string, id = "one"): Promise<KeyOutcome> =>
      keys.ask(message, id, { io, signIn }),
    refuseKeys: () => (isTaken = false),
    screen: () => screen,
    line: () => line,
  };
}

describe("a key in a message of the line chat", () => {
  it("is asked about with the question of the full screen, and Enter alone gives the message back", async () => {
    const { says, screen, line } = chat([""]);
    expect(await says(ANTHROPIC)).toBe("kept");
    expect(screen().trim().split(/\n\s*/u)).toEqual([
      "This looks like a key for Anthropic. Send it to the model?",
      "1  Back to my message",
      "2  Send it as it is",
      "3  No, use it to sign in",
      "Type a number. Enter alone gives you your message back.",
    ]);
    expect(line()).toBe(ANTHROPIC);
    expect(screen()).not.toContain(ANTHROPIC.slice(13, 23));
  });

  it("goes to the model with 2, and is not asked about again in this chat, but in the next one", async () => {
    const { says, screen } = chat(["2", ""]);
    expect(await says(`why does ${ANTHROPIC} fail`)).toBe("send");
    const once = screen();
    expect(await says(`and ${ANTHROPIC} now?`)).toBe("send");
    expect(screen()).toBe(once);
    expect(await says(ANTHROPIC, "another chat")).toBe("kept");
  });

  it("signs in with 3, and the rest of the message comes back without the key", async () => {
    const alone = chat(["3"]);
    expect(await alone.says(ANTHROPIC)).toBe("kept");
    expect(alone.signedIn).toEqual([["anthropic", ANTHROPIC, ""]]);
    expect(alone.line()).toBe("");
    const withWords = chat(["3"]);
    await withWords.says(`use ${ANTHROPIC} from now on`);
    expect(withWords.line()).toBe("use [key] from now on");
    const refused = chat(["3"]);
    refused.refuseKeys();
    await refused.says(ANTHROPIC);
    expect(refused.line()).toBe(ANTHROPIC);
  });

  it("has no sign-in when its beginning does not say whose it is, or when there are two", async () => {
    for (const message of [GITHUB, `sk-${"Fa1keMadeUp".repeat(4)}Zz9Q`, `${ANTHROPIC} ${GITHUB}`]) {
      const { says, screen, signedIn } = chat(["3", "1"]);
      expect(await says(message), message).toBe("kept");
      // A number means the same in every form of the question.
      expect(screen()).toMatch(
        /\n {2}1 {2}Back to my message\n {2}2 {2}Send (?:it as it is|them as they are)\n/u,
      );
      expect(screen()).not.toContain("sign in");
      expect(signedIn).toEqual([]);
    }
  });

  it("is never sent by an answer that came before the question could be read, or by another word", async () => {
    const { says, screen, line } = chat(["!2", "send", "hello there"]);
    expect(await says(ANTHROPIC)).toBe("kept");
    expect(screen()).toContain("that came before the question could be read");
    expect(screen()).toContain("That is not an answer here.");
    expect(line()).toBe(`${ANTHROPIC}\nsend\nhello there`);
    expect(await chat([undefined]).says(ANTHROPIC)).toBe("kept");
  });

  it("ends with Ctrl-C and nothing else does, and the message is not sent", async () => {
    const { says, signedIn, stop } = chat(["Ctrl-C", "2"]);
    expect(stop()).toBe(false);
    expect(await says(ANTHROPIC)).toBe("stopped");
    expect(signedIn).toEqual([]);
    expect(stop()).toBe(false);
    expect(await says(ANTHROPIC)).toBe("send");
  });

  it("keeps the message that somebody was writing when the question came", async () => {
    const { says, line } = chat(["2 more", "1"], "make the button ");
    expect(await says(ANTHROPIC)).toBe("kept");
    expect(line()).toBe(`make the button 2 more\n${ANTHROPIC}`);
  });

  it("asks nothing about a message without one, about /login and about a line for the shell", async () => {
    const { says, screen } = chat([]);
    for (const message of ["what is next?", `/login anthropic ${ANTHROPIC}`, `!echo ${ANTHROPIC}`])
      expect(await says(message), message).toBe("send");
    expect(screen()).toBe("");
  });
});
