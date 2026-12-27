/** The password in the address of a server that is connected in the chat. Every password here is put together when the test runs. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withoutServerPasswords } from "./address-password.js";
import { keysHidden } from "./hidden-keys.js";
import { parseMcpAddArgs } from "./mcp-add.js";
import { credentialsGiven } from "./mcp-server-words.js";
import { draftHoldsKey, withShortKeys } from "./typed-keys.js";
import { asItIsKept } from "./tui/kept-words.js";
import { fileTuiInputHistoryStore } from "./tui/input-history-store.js";
import { initialTuiState, applyTuiEvent } from "./tui/state.js";

const PLAIN = ["blue", "Horse", "7"].join("");
const FORMS: readonly (readonly [
  form: string,
  before: string,
  password: string,
  behind: string,
])[] = [
  ["postgres", "postgres://ada:", PLAIN, "@db.example.com:5432/shop"],
  [
    "postgresql with a question behind it",
    "postgresql://ada:",
    PLAIN,
    "@db/shop?sslmode=require&mail=a@b.example",
  ],
  ["mysql", "mysql://root:", PLAIN, "@127.0.0.1:3306/shop"],
  ["mongodb+srv", "mongodb+srv://ada:", PLAIN, "@cluster.example.net/shop"],
  [
    "several hosts",
    "mongodb://ada:",
    PLAIN,
    "@one.example:27017,two.example:27017/shop?replicaSet=r",
  ],
  ["redis without a user", "redis://:", PLAIN, "@127.0.0.1:6379/0"],
  ["https", "https://ada:", PLAIN, "@mcp.example.com/mcp"],
  ["percent signs", "postgres://ada:", `${PLAIN}%40%2Fx`, "@db/shop"],
  ["an @ in it", "postgres://ada:", `${PLAIN}@x@y`, "@db/shop"],
  ["a colon in it", "postgres://ada:", `${PLAIN}:x`, "@db/shop"],
  ["a slash in it", "postgres://ada:", `${PLAIN}/x`, "@db/shop"],
  ["a # and a ? in it", "postgres://ada:", `${PLAIN}#x?y`, "@db/shop"],
  ["a beginning as a key has", "postgres://ada:", `abc-${PLAIN}`, "@db/shop"],
  ["a letter with an accent", "postgres://ada:", `${PLAIN}à`, "@db/shop"],
];
const lineOf = (address: string): string => `/mcp add shop npx -y server-shop ${address}`;

describe("a password in the address of a server", () => {
  let home: string;
  let file: string;
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "omega-address-"));
    file = path.join(home, "chat-input-history.jsonl");
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  describe.each(FORMS)("%s", (_form, before, password, behind) => {
    const line = lineOf(`${before}${password}${behind}`);
    const shown = lineOf(`${before}[redacted]${behind}`);

    it("is hidden in the chat, in what is kept and in the history, and the rest stays", () => {
      const state = applyTuiEvent(initialTuiState({} as never), { type: "localEcho", text: line });
      expect(state.messages.at(-1)?.text).toBe(shown);
      expect(withShortKeys(line)).toBe(shown);
      expect(asItIsKept(line)).toBe(shown);
      const store = fileTuiInputHistoryStore(file);
      store.append(line);
      expect(readFileSync(file, "utf8")).not.toContain(PLAIN);
      expect(fileTuiInputHistoryStore(file).load()).toEqual([shown]);
    });

    it("is drawn as dots in the message box, without its first letters and without the note about keys", () => {
      const hidden = keysHidden(line);
      expect(hidden?.text).toBe(lineOf(`${before}••••••${behind}`));
      expect(hidden?.hasKey).toBe(false);
    });

    it("goes to the server as it was typed", () => {
      const parsed = parseMcpAddArgs(line.split(" ").slice(2));
      expect(parsed.ok && parsed.entry.args?.at(-1)).toBe(`${before}${password}${behind}`);
    });
  });

  it("is hidden behind /connect too, and twice in one line", () => {
    const address = (hidden: string): string =>
      `postgres://ada:${hidden}@db/shop mysql://bo:${hidden}@db/shop`;
    expect(withShortKeys(`/connect shop ${address(PLAIN)}`)).toBe(
      `/connect shop ${address("[redacted]")}`,
    );
  });

  it("leaves a history that an earlier version wrote as it is, byte for byte, when two chats start and write", () => {
    const entry = (text: string): string =>
      `${JSON.stringify({ at: "2026-12-01T00:00:00.000Z", text })}\n`;
    const old = `${entry("grüße an http://localhost:3000/@ada")}not json\n${entry(lineOf(`postgres://ada:${PLAIN}à@db/shop`))}${entry("hello")}`;
    writeFileSync(file, old);
    const chats = [fileTuiInputHistoryStore(file), fileTuiInputHistoryStore(file)];
    for (const chat of chats) expect(chat.load()).toHaveLength(3);
    expect(readFileSync(file, "utf8")).toBe(old);
    for (const chat of chats) chat.append(lineOf(`mysql://bo:${PLAIN}@db/shop`));
    fileTuiInputHistoryStore(file).load();
    const now = readFileSync(file, "utf8");
    expect(now.slice(0, old.length)).toBe(old);
    expect(now.slice(old.length)).not.toContain(PLAIN);
    expect(now.slice(old.length).split(lineOf("mysql://bo:[redacted]@db/shop"))).toHaveLength(3);
  });

  it("is not saved with a line that was not sent", () => {
    expect(draftHoldsKey({ text: lineOf(`postgres://ada:${PLAIN}@db/shop`), pastes: [] })).toBe(
      true,
    );
    expect(draftHoldsKey({ text: lineOf("postgres://ada@db/shop"), pastes: [] })).toBe(false);
  });

  it("is not saved as the mark when a line comes back from the history", () => {
    const parsed = parseMcpAddArgs(lineOf("postgres://ada:[redacted]@db/shop").split(" ").slice(2));
    expect(parsed.ok ? "" : parsed.error).toContain("password in the address is hidden");
  });

  it("stands in no message about a line that cannot be read", () => {
    const words = ["shop", `postgres://ada:${PLAIN}/x@db/shop`, "--header", "A=b"];
    const parsed = parseMcpAddArgs(words);
    expect(parsed.ok ? "" : parsed.error).toContain("postgres://ada:[redacted]@db/shop");
    expect(parsed.ok).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain(PLAIN);
  });

  it("is hidden in what the server itself writes, also with a slash in it", () => {
    expect(credentialsGiven([`postgres://ada:${PLAIN}/x@db/shop`])).toContain(`${PLAIN}/x`);
  });

  it.each([
    lineOf("postgres://db.example.com:5432/shop"),
    lineOf("postgres://ada@db.example.com/shop"),
    lineOf("postgres://ada:$DB_PASS@db/shop"),
    lineOf("postgres://ada:${DB_PASS}@db/shop"),
    lineOf("postgres://ada:<password>@db/shop"),
    "/mcp add docs https://mcp.example.com:8443/a@b",
    "/mcp add docs http://localhost:3000/@scope/name",
    "/mcp add docs http://[::1]:3000/@scope/name",
    "/mcp add docs https://example.com/mcp?mail=ada@example.com",
    "/mcp add git uvx mcp-server-git --repository git@github.com:acme/shop.git",
    "/mcp add git uvx mcp-server-git --repository ssh://git@github.com:22/acme/shop.git",
    "/mcp add mail npx -y @scope/mail@1.2.3 ada@example.com",
    "/mcp list",
    "/connect github",
    `Why does postgres://ada:${PLAIN}@db/shop not answer?`,
  ])("is not made up where there is none, and an ordinary message stays: %s", (text) => {
    expect(withoutServerPasswords(text)).toBe(text);
    expect(withShortKeys(text)).toBe(text);
    expect(keysHidden(text)).toBeUndefined();
  });

  it("is looked for in the time of the text's length", () => {
    for (const piece of ["a://b:", "a:b:c@", "a://b:/@", "x:y", "a://"]) {
      const started = performance.now();
      withoutServerPasswords(`/mcp add ${piece.repeat(200_000 / piece.length)}`);
      expect(performance.now() - started, piece).toBeLessThan(3_000);
    }
  });
});
