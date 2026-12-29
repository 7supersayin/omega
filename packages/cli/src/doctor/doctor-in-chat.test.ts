import { describe, expect, it } from "vitest";
import { DEFAULT_TRAJECTDB_LOOPBACK_URL } from "../chat/trajectdb-bridge.js";
import { receiptCellWidth } from "../chat/tui/receipt-layout.js";
import { checkBrowser, type DoctorCheckResult } from "./checks.js";
import { commandsCheck, doctorInChat, type DoctorInChat } from "./doctor-in-chat.js";
import { networkCheck } from "./doctor-words.js";

const check = (id: string, more: Partial<DoctorCheckResult> = {}): DoctorCheckResult => ({
  id,
  group: "core",
  label: id,
  status: "ok",
  measured: "",
  expected: "",
  ...more,
});
const node = check("node", { measured: "Node v22.18.0" });
const key = check("credentials", {
  measured: "key found: openai (API-key env var, not stored), not checked with openai",
});
const noModel = check("credentials", {
  status: "warn",
  measured: "none connected",
  fixCommand: "omega login",
});
const said = (more: Partial<DoctorInChat> = {}): readonly string[] =>
  doctorInChat({
    status: { toolCount: 56, mcpNotes: [] },
    results: [node, key],
    hasAnswered: false,
    env: {},
    ...more,
  })
    .trim()
    .split("\n")
    .map((row) => row.trim());

describe("/doctor for a person", () => {
  it("says that everything works only after a model has answered", () => {
    expect(said()).toEqual([
      "Nothing is broken. No model has answered in this chat yet.",
      "Fine: Node v22.18.0 · Model",
    ]);
    expect(said({ hasAnswered: true })[0]).toBe("Everything works.");
  });

  it("puts what is broken first, then what is to do, each with the command that helps", () => {
    expect(
      said({
        status: { toolCount: 0, mcpNotes: ["⚠ jira did not start"] },
        results: [
          check("node", { status: "fail", measured: "Node v18.1.0", fixCommand: "nvm install 22" }),
          noModel,
        ],
      }),
    ).toEqual([
      "3 things are broken",
      "Tools             None could be loaded",
      "Connected tools   jira did not start",
      "Node              Node v18.1.0 is too old. Omega needs 22.18.0 or newer",
      "nvm install 22",
      "To do",
      "Model             No model is connected · /login",
      "Every check: omega doctor --verbose",
    ]);
  });

  it("says in one plain sentence what a command could reach, and nothing of the kernel", () => {
    const commands = check("host-sandbox", {
      status: "warn",
      measured:
        "chat's shell runs without filesystem isolation (no user namespaces), so the home directory's credential stores stay readable",
      fixHint: "sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0",
    });
    const text = said({ hasAnswered: true, results: [node, key, commands] });
    expect(text.slice(0, 4)).toEqual([
      "Everything works.",
      "You may want",
      "Commands   A command could read every file that you can read",
      "omega doctor sandbox",
    ]);
    expect(text.join("\n")).not.toMatch(/sysctl|kernel|namespace/u);
  });

  it.each([
    [checkBrowser({}), "npm i -g playwright@1.65.1"],
    [checkBrowser({ playwrightVersion: "1.65.1" }), "npx -y playwright@1.65.1 install chromium"],
  ])("does not call web pages fine without a browser, and names one next step", (browser, step) => {
    const text = said({ results: [node, browser] });
    expect(text).toContain("Web pages   Omega cannot look at web pages yet");
    expect(text).toContain(step);
    expect(text).toContain("Fine: Node v22.18.0");
  });

  it("says whether a proxy is used and what is missing, never its address", () => {
    const proxy = { HTTPS_PROXY: "http://user:pw@10.0.0.1:8080" };
    const asked = { ...proxy, NODE_USE_ENV_PROXY: "1" };
    expect(networkCheck({}, "24.1.0")).toEqual([]);
    expect(networkCheck({ ...proxy, NODE_USE_ENV_PROXY: "0" }, "24.1.0")).toEqual([]);
    expect(networkCheck(asked, "22.21.0")).toMatchObject([{ thing: "Proxy", state: "fine" }]);
    expect(networkCheck(asked, "22.18.0")[0]?.words).toContain("needs Node 22.21 or newer");
    const [unasked] = networkCheck(proxy, "24.1.0");
    expect(unasked?.words).toBe("Omega does not use your proxy");
    expect(unasked?.command).toBe("NODE_USE_ENV_PROXY=1 omega");
    expect(said({ env: proxy }).join("\n")).not.toMatch(/user:pw|10\.0\.0\.1/u);
  });

  it("goes on when the look at what a command can reach fails", () => {
    const failed = commandsCheck(() => {
      throw new Error("no such probe");
    });
    const text = said({ results: [node, ...failed] });
    expect(text.join("\n")).toContain("Omega could not check what a command can reach");
    expect(text.join("\n")).not.toContain("no such probe");
    expect(commandsCheck(() => undefined)).toEqual([]);
  });

  it("speaks of memory only when a server that was asked does not answer", () => {
    const memory = { connected: false, droppedRemoteRecords: 0 };
    expect(said({ memory }).at(-1)).toContain("· Memory");
    const looked = { ...memory, url: DEFAULT_TRAJECTDB_LOOPBACK_URL, lastProbeError: "refused" };
    expect(said({ memory: looked }).at(-1)).toContain("· Memory");
    expect(said({ memory: { ...looked, droppedRemoteRecords: 1 } }).join("\n")).toContain(
      "does not answer",
    );
    const silent = said({
      memory: { ...memory, url: "http://db:8080", lastProbeError: "refused" },
    });
    expect(silent.join("\n")).toContain("Your TrajectDB server does not answer.");
    expect(silent.join("\n")).not.toContain("http://db");
  });

  it("names the company whose key was refused", () => {
    const refused = check("credentials", {
      status: "fail",
      measured: "key rejected: anthropic (HTTP 401: invalid x-api-key)",
      fixCommand: "omega login anthropic --api-key",
    });
    expect(said({ results: [refused] }).slice(0, 2)).toEqual([
      "1 thing is broken",
      "Model   Anthropic does not accept your key · /login",
    ]);
  });

  describe("in the width of the terminal", () => {
    const long: DoctorInChat = {
      status: { toolCount: 5, mcpNotes: ["⚠ jira did not start"] },
      results: [
        node,
        key,
        check("mcp-config"),
        check("user-config"),
        check("update-cache"),
        checkBrowser({ playwrightVersion: "1.65.1" }),
      ],
      memory: { connected: false, droppedRemoteRecords: 1 },
      hasAnswered: false,
      env: {},
      notes: [
        "A folder is open to a group of this computer: 日本語 and /a/very/long/path".repeat(2),
      ],
    };
    // Not trimmed: the blanks in front take room too.
    const rowsAt = (columns?: number): readonly string[] =>
      doctorInChat({ ...long, columns }).split("\n");
    const letters = (rows: readonly string[]): string => rows.join("").replace(/\s/gu, "");

    it.each([
      [80, 80],
      [40, 40],
      [undefined, 78],
      [0, 78],
    ])("keeps every row of a terminal of %s columns within %s", (columns, most) => {
      const rows = rowsAt(columns);
      expect(rows.filter((row) => receiptCellWidth(row) > most)).toEqual([]);
      expect(letters(rows)).toBe(letters(rowsAt(Infinity)));
    });

    it("breaks the warning of TrajectDB between words, below its own words", () => {
      const at80 = rowsAt(80);
      const first = at80.findIndex((row) => row.includes("Your TrajectDB server"));
      const column = at80[first]!.indexOf("Your");
      expect(at80[first + 1]).toBe(`${" ".repeat(column)}computer`);
      expect(at80[first + 2]).toBe(`${" ".repeat(column)}/trajectdb`);
    });

    it("leaves a command whole in a narrow terminal", () => {
      expect(rowsAt(40)).toContain("    /trajectdb");
    });

    it("leaves the rows whole for a place that breaks them itself", () => {
      expect(rowsAt(Infinity).join("\n")).toContain(
        "Your TrajectDB server does not answer. Omega saves on this computer\n",
      );
    });
  });
});
