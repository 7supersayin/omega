import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { buildTrustCeremony } from "./directory-trust.js";
import { runLineModeTrustCard } from "./directory-trust-line-card.js";
import { projectPermissionSettings } from "./directory-trust-permissions.js";
import { directoryTrustPreview } from "./directory-trust-preview.js";
import {
  directoryTrustStatusJson,
  formatDirectoryTrustStatus,
  readDirectoryTrustStatus,
} from "./directory-trust-status.js";
import {
  NOT_SHOWN,
  shownProfile,
  shownSetting,
  shownWorktreeFile,
} from "./directory-trust-values.js";
import { createProfile } from "./profiles.js";
import { TrustPrompt } from "./tui/components/TrustPrompt.js";
import { promptTakesEnter } from "./tui/prompt-ready.test-helper.js";
import { defaultTuiTheme } from "./tui/theme.js";

/** Keys of the kinds that vendors and people make, new ones in each run. */
const KEYS: readonly (readonly [string, () => string])[] = [
  ["base64url", () => randomBytes(32).toString("base64url")],
  ["base64", () => randomBytes(48).toString("base64")],
  ["hexadecimal", () => randomBytes(20).toString("hex")],
  ["a UUID", () => randomUUID()],
  ["letters and digits", () => `Zq${randomBytes(11).toString("hex")}`],
];
/** What some vendors put before a key. */
const START = {
  openai: ["sk", "proj", ""].join("-"),
  github: ["ghp", ""].join("_"),
  pypi: "pypi-",
};
/** Where a key stands in a command. */
const COMMANDS: readonly ((key: string) => string)[] = [
  (key) => `OPENAI_API_KEY=${START.openai}${key} npm test`,
  (key) => `curl -H 'Authorization: Bearer ${key}' https://api.example.com`,
  (key) => `curl -H "x-api-key: ${key}" https://api.example.com`,
  (key) => `curl -u bob:${key} https://example.com`,
  (key) => `git clone https://bob:${key}@example.com/x.git`,
  (key) => `git push https://${START.github}${key}@example.com/x`,
  (key) => `npm publish --token ${key}`,
  (key) => `mysql -u root -p${key} db`,
  (key) => `PGPASSWORD=${key} psql -h db`,
  (key) => `docker login -u bob -p ${key} reg.example.com`,
  (key) => `export AWS_SECRET_ACCESS_KEY=${key} && make`,
  (key) => `deploy --password ${key}`,
  (key) => `deploy --password=${key}`,
  (key) => `deploy --api-key=${key}`,
  (key) => `curl 'https://example.com/x?api_key=${key}&a=1'`,
  (key) => `curl 'https://example.com/x?token=${key}'`,
  (key) => `psql postgres://bob:${key}@db.example.com/x`,
  (key) => `redis-cli -a ${key}`,
  (key) => `sshpass -p ${key} ssh bob@example.com`,
  (key) => `SECRET_TOKEN='${key}' ./run.sh`,
  (key) => `env GITHUB_TOKEN=${START.github}${key} gh pr list`,
  (key) => `twine upload -u __token__ -p ${START.pypi}${key}`,
  (key) => `npm test ${"a".repeat(120)} --token=${key}`,
  (key) => `echo ${"b".repeat(140)} API_KEY=${key}`,
  (key) => `echo ${key}`,
  (key) => `${key} --version`,
];
/** Whether a piece of six characters of the key can be read in the text. */
const isIn = (key: string, text: string): boolean => {
  const low = key.toLowerCase();
  return Array.from({ length: low.length - 5 }, (_, at) => low.slice(at, at + 6)).some((piece) =>
    text.includes(piece),
  );
};
/** A text as it is read from a screen: without its frame, its lines joined. */
const flat = (text: string): string => text.toLowerCase().replace(/[│╭╮╰╯─\s]/gu, "");

let top = "";
beforeEach(() => {
  top = mkdtempSync(path.join(tmpdir(), "omega-trust-values-"));
  mkdirSync(path.join(top, "ws", ".omega"), { recursive: true });
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

describe("what a trust question shows of a value", () => {
  it.each([
    ["make test", "make test"],
    ["npm ci", "npm ci"],
    [["npm", "ci"], "npm ci"],
    ["make", "make"],
    ["npm run build", `npm run ${NOT_SHOWN}`],
    [`npm ci${" ".repeat(20_000)}`, "npm ci"],
    [`npm ci${" ".repeat(20_000)}x`, `npm ci ${NOT_SHOWN}`],
    [["npm", "ci", ..."\n".repeat(20_000), "x"], `npm ci ${NOT_SHOWN}`],
    ["npm ci\u200b", `npm ${NOT_SHOWN}`],
    ["npm ci && node x.js", `npm ci ${NOT_SHOWN}`],
    ["curl -s https://example.com", `curl ${NOT_SHOWN}`],
    ["./gradlew check", "./gradlew check"],
    ["./run.sh now", NOT_SHOWN],
    ["A=b make", NOT_SHOWN],
    ["", NOT_SHOWN],
    [7, NOT_SHOWN],
  ])("of the command %j: %s", (command, shown) => {
    expect(shownSetting("setup.verification", [command])).toBe(shown);
  });

  it.each([
    ["/srv/data"],
    ["~/trees"],
    ["../x_y-z"],
    ["C:\\work\\a"],
    ["/srv/Projekte/Größe 2026/v1.12.0"],
    [".env"],
    ["node_modules"],
    ["packages/*/dist"],
    ["./backup-2026-12-25"],
    ["/mnt/disk1/datasets/imagenet2012"],
    ["$HOME/data"],
    ["packages/*"],
  ])("of a path of ordinary words all: %s", (value) => {
    expect(shownSetting("setup.sandboxRoots", [value])).toBe(value);
  });

  it.each([
    ["/mnt/disk1/datasets/Zq74b5b07fe33c1a", "/mnt/disk1/datasets/[set, not shown]"],
    ["/srv/abcdefghijklmnop/x", "/srv/[set, not shown]"],
    ["/srv/abcd-efgh-ijkl-mnop", "/srv/[set, not shown]"],
    ["/srv/https://bob:word@example.com", NOT_SHOWN],
    ["https://bob:word@example.com/srv", NOT_SHOWN],
    ["/x?a=1", "/[set, not shown]"],
    ["/srv/data/q1w2e3r4t5y6/../../../../etc", NOT_SHOWN],
    ["/srv/data/q1w2e3r4t5y6/..", NOT_SHOWN],
    [`/srv/${"data/".repeat(40)}../../etc`, NOT_SHOWN],
    [`/${"data/".repeat(31)}ab/../etc`, NOT_SHOWN],
    ["/srv/q1w2e3r4t5y6/a..b", "/srv/[set, not shown]"],
    ["/srv/../etc", "/srv/../etc"],
  ])("of a path its front part of ordinary words: %s", (value, shown) => {
    expect(shownSetting("setup.sandboxRoots", [value])).toBe(shown);
  });

  it.each([
    ["../fxruGcfo/9kQz+T7bWm2/Lr8Xv0aPq", "../[set, not shown]"],
    ["../yyspba/9kQz+T7bWm2Lr8Xv0aPq", "../[set, not shown]"],
    ["/srv/b/xd1/gxVyjm/9kQz+T7bWm2Lr8Xv0aPq/data", "/srv/[set, not shown]"],
    ["Gnfog5/9kQz+T7bWm2Lr8Xv0aPq", NOT_SHOWN],
    [".env.mjmbFwip/9kQz+T7bWm2Lr8Xv0aPq", NOT_SHOWN],
    ["C:\\work\\ZsgLpbkIxdmc/9kQz+T7bWm2Lr8Xv0aPq", "C:\\work\\[set, not shown]"],
    ["$HOME/Projects/acme/9kQz+T7bWm2Lr8Xv0aPq", "$HOME/Projects/[set, not shown]"],
  ])("no word before the rest of a key that has a / in it: %s", (value, shown) => {
    expect(shownSetting("setup.sandboxRoots", [value])).toBe(shown);
  });

  it.each([
    ["setup.sandboxRoots", ["x?a=1", "bob@example.com", "word", "a\u001b[2J", { a: "b" }]],
    ["setup.shellEnvironment", { kind: "word", path: "word" }],
    ["webFetch", { allowCidrs: ["word", "10.0.0.0/8/word"], word: true }],
    ["worktree", "word"],
    ["a setting of a later version", "word"],
  ])("of %s nothing that is no ordinary value", (name, value) => {
    const shown = shownSetting(name, value);
    expect(shown.replaceAll(NOT_SHOWN, "")).toMatch(/^(?:kind |path |allowCidrs |1 more |[, ])*$/u);
    expect(shown).toContain(NOT_SHOWN);
  });

  it("of addresses, numbers and yes or no all", () => {
    const allowCidrs = ["10.0.0.0/8", "fd00::/8", "127.0.0.1", "::1"];
    expect(shownSetting("webFetch", { allowCidrs })).toBe(`allowCidrs ${allowCidrs.join(", ")}`);
    expect(shownWorktreeFile({ submodules: true, setup: "npm ci", copy: [".env"] })).toBe(
      "submodules true, setup npm ci, copy .env",
    );
  });

  it("the name of a profile only when it is the person's own", () => {
    const env = { OMEGA_HOME: path.join(top, "home") };
    expect(shownProfile("work", env)).toBe(NOT_SHOWN);
    createProfile({ name: "work", env });
    expect(shownProfile("work", env)).toBe("work");
  });

  it.each([
    ["hunter2"],
    ["letmein"],
    ["Sommer2026"],
    ["abcdefghijklmnop"],
    ["abcd efgh ijkl mnop"],
    ["correct-horse-battery-staple"],
    ["20261225"],
    ["test"],
  ])("no password that is an ordinary word, in a command or a name: %s", (password) => {
    const text = [
      shownSetting("setup.commands", { build: password, test: `./deploy.sh ${password}` }),
      shownSetting("setup.verification", [`make ${password}x`, `mysql -p${password}`]),
      shownSetting("setup.sandboxRoots", [password]),
      shownSetting("setup.shellEnvironment", { kind: "bash-env", path: password }),
      shownSetting("worktree", { root: password, [password]: true }),
      shownWorktreeFile({ setup: `deploy ${password}`, copy: [password], [password]: 1 }),
      shownProfile(password.replaceAll(" ", "-").toLowerCase(), { OMEGA_HOME: top }),
    ].join("\n");
    const left = text.replaceAll(/\b(?:build|test|kind bash-env|make)\b/gu, "");
    for (const word of password.split(" ")) expect(left).not.toContain(word);
  });

  it.each(KEYS)("no key, wherever a folder's file holds it: %s", async (_kind, make) => {
    const keys: string[] = [];
    const key = (): string => {
      keys.push(make());
      return keys.at(-1)!;
    };
    const commands = COMMANDS.map((command) => command(key()));
    const config = {
      permissionMode: "auto-edit",
      profile: `p-${START.github}${key()}`,
      worktree: { root: `../${key()}` },
      setup: {
        commands: { build: commands[0], test: commands[1], lint: `TOKEN=${key()} make lint` },
        verification: commands,
        sandboxRoots: [`/srv/https://bob:${key()}@example.com`, `/srv/${key()}/data`, key()],
        shellEnvironment: { kind: "bash-env", path: `/x?api_key=${key()}` },
      },
    };
    const folder = path.join(top, "ws");
    const write = (name: string, held: object): void =>
      writeFileSync(path.join(folder, ".omega", name), JSON.stringify(held));
    write("chat.config.json", config);
    write("config.json", { profile: key() });
    write("worktree.json", { setup: `TOKEN=${key()} npm ci`, copy: [`.env.${key()}`] });
    const env = { OMEGA_HOME: path.join(top, "home") };
    const status = await readDirectoryTrustStatus({ workspaceRoot: folder, env, gitRoot: null });
    const { inventory } = status;
    let line = "";
    const answers = ["p", ""];
    await runLineModeTrustCard({
      workspaceRoot: folder,
      env,
      write: (text) => void (line += text),
      readAnswer: async () => answers.shift(),
    });
    const ceremony = buildTrustCeremony({ workspaceRoot: folder, homeDir: "/home/dev" });
    const draw = async (columns: number, rows: number, isShort: boolean): Promise<string> => {
      const { lastFrame, stdin, unmount } = render(
        <TrustPrompt
          theme={defaultTuiTheme}
          {...{ ceremony, columns, rows, inventory }}
          onDecide={() => undefined}
          opensOn={isShort ? "trusted" : "reduced"}
        />,
      );
      if (!isShort) {
        await promptTakesEnter();
        stdin.write("p"); // the same as the line "Show what the folder brings"
        await vi.waitFor(() => expect(lastFrame()).toContain("Hide what the folder brings"));
      }
      const frame = lastFrame() ?? "";
      unmount();
      return frame;
    };
    const places: Record<string, string> = {
      "the command and its status": formatDirectoryTrustStatus(status, 80),
      "status --json": JSON.stringify(directoryTrustStatusJson(status)),
      "line mode and its preview": line,
      "the card": await draw(140, 90, false),
      "a small card": await draw(80, 34, false),
      "the short card": await draw(80, 24, true),
      "the preview of the card": directoryTrustPreview(folder, env).join("\n"),
      "/cd": (projectPermissionSettings(folder)?.items ?? []).join(", "),
    };
    for (const [place, text] of Object.entries(places)) {
      expect(flat(text), place).toContain("setup.commands");
      expect(keys.filter((one) => isIn(one, flat(text))).length, `${place}\n${text}`).toBe(0);
    }
    const names = ["setup.verification", "setup.sandboxRoots", "setup.shellEnvironment"];
    for (const name of [...names, "worktree.json", "worktree root", "[set, not shown]"])
      expect(places["/cd"]).toContain(name);
  });

  it("at most 200 entries of a list", () => {
    const many = Array.from({ length: 5_000 }, (_, at) => `/srv/${at}`);
    expect(shownSetting("setup.sandboxRoots", many)).toMatch(/\/srv\/199, and 4800 more entries$/u);
  });
});
