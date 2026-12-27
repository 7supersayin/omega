/** `@` in a chat that has just been opened: the files are there from the first moment, and an ordinary sentence goes out as typed. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, InMemoryMemoryStore } from "@omega/core";
import { render } from "ink-testing-library";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLiveTuiController } from "./live-controller.js";
import { Composer } from "./components/Composer.js";
import { defaultTuiTheme } from "./theme.js";
import type { ChatTuiController } from "./types.js";

const made: string[] = [];
afterEach(() => {
  for (const one of made.splice(0)) rmSync(one, { recursive: true, force: true });
});

/** A small project with git, which leaves what is built and installed out, as most do. Nearly every word fits something there. */
function project(): string {
  const at = mkdtempSync(path.join(tmpdir(), "omega-from-the-start-"));
  made.push(at);
  const files = [
    ...[
      "src/cart.js",
      "src/checkout/mail.js",
      "src/codeReview.ts",
      "README.md",
      "out/sales.png",
      ".env",
    ],
    ...["packages/doctrine/MariaDBPlatform.php", "vendor/doctrine/MariaDBPlatform.php"],
    ...["dist/types/node.d.ts", "dist/home.js", "coverage/home.html", "dist/johnSmith.js"],
  ];
  for (const name of files) {
    mkdirSync(path.dirname(path.join(at, name)), { recursive: true });
    writeFileSync(path.join(at, name), `${name}\n`);
  }
  writeFileSync(path.join(at, ".gitignore"), "out/\n.env\nvendor/\npackages/\ndist/\ncoverage/\n");
  for (const args of [
    ["init", "-q"],
    ["add", "-A"],
  ])
    execFileSync("git", args, { cwd: at, stdio: "ignore" });
  return at;
}

/** A chat that has been made and has not started: its sandbox is not there yet. */
function beforeTheStart(): Pick<ChatTuiController, "listPathEntries" | "findPaths"> {
  const workspace = project();
  return createLiveTuiController({
    io: { memory: new InMemoryMemoryStore(), sessionStore: new InMemoryDurableRunStore() },
    args: ["--model", "fixture", "--brain-dir", path.join(workspace, ".brain")],
    workspaceRoot: workspace,
  });
}

function box(
  { listPathEntries, findPaths }: ReturnType<typeof beforeTheStart>,
  skillMentionNames: readonly string[] = [],
) {
  const sent: string[] = [];
  function Harness() {
    const [value, setValue] = useState("");
    return (
      <Composer
        theme={defaultTuiTheme}
        value={value}
        skillMentionNames={skillMentionNames}
        onChange={setValue}
        onSubmit={(text) => {
          sent.push(text);
          setValue("");
        }}
        {...(listPathEntries === undefined ? {} : { listPathEntries })}
        {...(findPaths === undefined ? {} : { findPaths })}
      />
    );
  }
  const { stdin, lastFrame } = render(<Harness />);
  return { type: (text: string) => stdin.write(text), sent, frame: () => lastFrame() ?? "" };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("@ before the chat is ready", () => {
  it("lists the files of the project, and what git leaves out behind them", async () => {
    const { type, frame } = box(beforeTheStart());
    type("@");
    await vi.waitFor(() => expect(frame()).toContain("@README.md"), { timeout: 5_000 });
    expect(frame()).not.toContain(".env");
    expect(frame().indexOf("@out/")).toBeGreaterThan(frame().indexOf("@src/"));
  });

  it("finds a file by its name, also in a folder that git leaves out", async () => {
    const { type, frame } = box(beforeTheStart());
    type("@mail");
    await vi.waitFor(() => expect(frame()).toContain("@src/checkout/mail.js"), { timeout: 5_000 });
    type("\u0015@sales");
    await vi.waitFor(() => expect(frame()).toContain("@out/sales.png"), { timeout: 5_000 });
  });

  it.each([
    ...["mail me @home", "ask @maria", "npm i @types/node", "thanks @john-smith"],
    ...["thanks @john-smith!", "is it @"],
  ])(
    "Enter behind “%s” sends it as typed, at once and later",
    async (sentence) => {
      const { type, sent } = box(beforeTheStart());
      // A bare @ is the question for the list; with a word behind it, it is a sentence.
      const text = sentence.endsWith("@") ? `${sentence} home` : sentence;
      type(text);
      type("\r");
      await vi.waitFor(() => expect(sent).toEqual([text]), { timeout: 5_000 });
      type(text);
      await pause(900);
      type("\r");
      await vi.waitFor(() => expect(sent).toEqual([text, text]), { timeout: 5_000 });
      // Letter by letter the list stands for a long time before the Enter.
      for (const letter of text) {
        type(letter);
        await pause(60);
      }
      await pause(400);
      type("\r");
      await vi.waitFor(() => expect(sent).toEqual([text, text, text]), { timeout: 5_000 });
    },
    20_000,
  );

  it("a file that git leaves out is offered and not marked; Down or Tab takes it", async () => {
    const { type, sent, frame } = box(beforeTheStart());
    const offered = async (): Promise<void> => {
      type("see @mariadb");
      await vi.waitFor(() => expect(frame()).toContain("@packages/doctrine/MariaDBPlatform.php"), {
        timeout: 5_000,
      });
      await pause(400);
      expect(frame()).not.toContain("❯ @");
      expect(frame()).toContain("Enter sends");
    };
    await offered();
    type("\t");
    await vi.waitFor(() =>
      expect(frame()).toContain("see @packages/doctrine/MariaDBPlatform.php "),
    );
    type("\u0015");
    await offered();
    type("\u001B[B");
    await vi.waitFor(() => expect(frame()).toContain("❯ @packages"));
    expect(frame()).toContain("Enter chooses");
    type("\r");
    await vi.waitFor(() =>
      expect(frame()).toContain("see @packages/doctrine/MariaDBPlatform.php "),
    );
    expect(sent).toEqual([]);
    type("\r");
    await vi.waitFor(() =>
      expect(sent.map((one) => one.trim())).toEqual(["see @packages/doctrine/MariaDBPlatform.php"]),
    );
  }, 20_000);

  it("who goes into a left-out folder with the arrows has its first file marked; who typed its name sends", async () => {
    const { type, sent, frame } = box(beforeTheStart());
    type("see @cove");
    await vi.waitFor(() => expect(frame()).toContain("@coverage/"), { timeout: 5_000 });
    type("\u001B[B");
    await vi.waitFor(() => expect(frame()).toContain("❯ @coverage/"));
    type("\r");
    await vi.waitFor(() => expect(frame()).toContain("❯ @coverage/home.html"));
    await pause(400);
    type("\r");
    await vi.waitFor(() => expect(frame()).toContain("see @coverage/home.html "));
    expect(sent).toEqual([]);
    type("\u0015what is in @coverage");
    await vi.waitFor(() => expect(frame()).toContain("❯ @coverage/"));
    await pause(400);
    type("\r");
    await vi.waitFor(() => expect(frame()).toContain("in @coverage/"));
    await vi.waitFor(() => expect(frame()).not.toContain("❯ @"));
    expect(frame()).toContain("@coverage/home.html");
    type("\r");
    await vi.waitFor(() => expect(sent).toEqual(["what is in @coverage/"]));
  }, 20_000);

  it("a skill whose whole name was typed goes out with Enter, also beside a file of that name", async () => {
    const { type, sent, frame } = box(beforeTheStart(), ["code-review"]);
    for (const letter of "use @code-review") {
      type(letter);
      await pause(60);
    }
    await vi.waitFor(() => expect(frame()).toContain("@src/codeReview.ts"), { timeout: 5_000 });
    await pause(400);
    type("\r");
    await vi.waitFor(() => expect(sent).toEqual(["use @code-review"]));
  }, 20_000);
});
