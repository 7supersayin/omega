import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { PublicProviderSummary } from "../../../auth/keyring.js";
import { refuseEnvKey } from "../../unnamed-model.js";
import { accountRows, hasAccounts, isOnlyKeys, withSavedSignIns } from "../account-rows.js";
import { CONSENT_SHORTCUT_ARM_MS } from "../consent-gesture.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import type { TuiModelOption } from "../types.js";
import { AccountsScreen } from "./AccountsScreen.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

const account = (vendor: string, more: Partial<TuiModelOption> = {}): TuiModelOption => ({
  vendor,
  label: vendor,
  defaultModel: "m",
  configured: true,
  via: "connect",
  ...more,
});
const ALL = [
  account("echo", { via: "local" }),
  account("openai", { authMode: "oauth" }),
  account("anthropic", { via: "env" }),
  account("groq", { label: "Groq" }),
  account("ollama", { via: "local", label: "Ollama (local)" }),
  account("gateway"),
  account("mistral", { configured: false, via: "none" }),
];

function open(options: readonly TuiModelOption[] = ALL, inUse = "openai") {
  const did: string[] = [];
  const { lastFrame, stdin } = render(
    <AccountsScreen
      theme={defaultTuiTheme}
      options={options}
      isInUse={(vendor) => vendor === inUse}
      named={(vendor) => (vendor === "openai" ? "anna@example.com" : undefined)}
      env={{ ANTHROPIC_API_KEY: "made-up" }}
      columns={100}
      rows={40}
      onAdd={() => did.push("add")}
      onStep={(vendor, step) => did.push(`${step} ${vendor}`)}
      onKey={(text) => did.push(`key ${text.length}`)}
      onBack={() => did.push("back")}
    />,
  );
  const screen = (): string => lastFrame() ?? "";
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      stdin.write(key);
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  };
  /** An Enter that is no second press of the one that opened the list. */
  const chooseFirst = async () => {
    await new Promise((resolve) => setTimeout(resolve, CONSENT_SHORTCUT_ARM_MS + 50));
    await press(ENTER);
  };
  return { did, screen, press, chooseFirst };
}
const DOWN = "\u001b[B";
const ENTER = "\r";
const ESC = "\u001b";

it("has every account once, with who pays, and none that is not connected", () => {
  const { screen } = open();
  expect(screen()).toMatch(/Accounts[^]*❯ Add an account or a key/u);
  expect(screen()).toMatch(/ChatGPT +anna@example\.com · your plan/u);
  expect(screen()).toMatch(/Anthropic +a key, from ANTHROPIC_API_KEY/u);
  expect(screen()).toMatch(/Groq +a saved key/u);
  expect(screen()).toMatch(/Ollama +runs on this computer/u);
  expect(screen()).toMatch(/Future AGI +your company's gateway/u);
  expect(screen()).not.toMatch(/mistral|echo|made-up/iu);
});

it("Enter adds one, and on an account it opens what can be done with it", async () => {
  const { did, screen, press, chooseFirst } = open();
  await press(DOWN, ENTER);
  expect(screen()).toMatch(/ChatGPT[^]*❯ Sign in again[^]*Sign out/u);
  expect(screen()).not.toContain("Use this one"); // it is in use
  await press(ESC);
  expect(screen()).toMatch(/❯ ChatGPT/u);
  await press(DOWN, DOWN, ENTER);
  expect(screen()).toMatch(/Groq[^]*❯ Use this one[^]*Paste another key[^]*Remove this key/u);
  await press(ENTER); // the same press, still held
  expect(did).toEqual([]);
  expect(screen()).toContain("this had only just opened");
  await chooseFirst();
  expect(did).toEqual(["use groq"]);
});

it("has something to do for a server that is in use, too", async () => {
  const { did, screen, press, chooseFirst } = open(
    [account("ollama", { via: "local", label: "Ollama (local)" })],
    "ollama",
  );
  await press(DOWN, ENTER);
  expect(screen()).toMatch(/Ollama[^]*❯ Choose another model/u);
  expect(screen()).not.toContain("Nothing found");
  await chooseFirst();
  expect(did).toEqual(["models ollama"]);
});

it("knows when only keys are to be deleted: nobody signs out of a key", () => {
  expect(isOnlyKeys(["the Anthropic key", "the Groq key"])).toBe(true);
  expect(isOnlyKeys(["the Anthropic key", "the sign-in to ChatGPT"])).toBe(false);
  expect(isOnlyKeys([])).toBe(false);
});

it("names the variable of a key also when the person said no to it", () => {
  const home = mkdtempSync(path.join(tmpdir(), "accounts-"));
  try {
    const env = {
      HOME: home,
      OMEGA_HOME: path.join(home, ".omega"),
      OPENROUTER_API_KEY: "made-up",
    };
    refuseEnvKey(env, "OPENROUTER_API_KEY");
    const options = [account("openrouter", { via: "env" })];
    expect(accountRows({ options, isInUse: () => false, env })[1]?.more).toBe(
      "a key, from OPENROUTER_API_KEY",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("offers no way out of what is not Omega's own, and a pasted key is a new account", async () => {
  const { did, screen, press } = open();
  await press(DOWN, DOWN, ENTER);
  expect(screen()).toMatch(/Anthropic[^]*❯ Use this one[^]*Paste another key/u);
  expect(screen()).not.toMatch(/Remove|Sign out/u);
  await press(ESC, ["sk", "ant", "api03", "MADEUP0123456789"].join("-"));
  expect(did.join()).toMatch(/^key \d+$/u);
  expect(screen()).not.toContain("MADEUP");
});

it("marks an account whose sign-in has ended", () => {
  const { screen } = open([
    account("groq"),
    account("anthropic", { authMode: "oauth", ended: "sign-in ended" }),
  ]);
  expect(screen()).toMatch(/❯ Claude +sign-in ended/u);
});

it("knows the sign-ins of Omega's own list too, and a server that only runs is no account", () => {
  const saved = [
    { provider: "openai", label: "OpenAI", connected: true, authMethod: "oauth_pkce" },
    { provider: "google", label: "Google", connected: false },
  ] as unknown as readonly PublicProviderSummary[];
  expect(withSavedSignIns([], saved)).toMatchObject([{ vendor: "openai", authMode: "oauth" }]);
  expect(withSavedSignIns([account("openai")], saved)).toHaveLength(1);
  const server = [account("ollama", { via: "local" })];
  expect(hasAccounts(server, () => false)).toBe(false);
  expect(hasAccounts(server, () => true)).toBe(true);
  expect(hasAccounts([account("groq")], () => false)).toBe(true);
});
