import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { modelSaid } from "../../model-name.js";
import { resetProviderListedModels, setProviderListedModels } from "../../../connect/models-dev.js";
import { VENDOR_PROFILES } from "../../../connect/vendor-metadata.js";
import { setManagedSettingsSystemPathForTests } from "../../managed-settings.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { modelsForVendor } from "../model-catalog.js";
import { defaultTuiTheme } from "../theme.js";
import type { TuiModelOption } from "../types.js";
import { connectProviderRowLabel, markedModelOf, ModelPicker, modelPickerAction, modelRowNotes, type ModelPickerProps } from "./ModelPicker.js";
import { rowsInFrame } from "./list-frame.test-helper.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(() => {
  cleanup();
  resetProviderListedModels();
  setManagedSettingsSystemPathForTests(undefined);
});

const DOWN = "\u001b[B";
const UP = "\u001b[A";
const ESC = "\u001b";
const own = (vendor: string, model: string, more: Partial<TuiModelOption> = {}): TuiModelOption => ({ vendor, label: vendor, defaultModel: model, configured: true, via: "connect", ...more });
const openai: TuiModelOption = { vendor: "openai", label: "OpenAI", defaultModel: VENDOR_PROFILES.openai.defaultModel, configured: true, via: "env" };
const anthropic: TuiModelOption = { vendor: "anthropic", label: "Anthropic", defaultModel: VENDOR_PROFILES.anthropic.defaultModel, configured: false, via: "none" };
const groq: TuiModelOption = { vendor: "groq", label: "Groq", defaultModel: "x", configured: false, via: "none" };
const echo: TuiModelOption = { vendor: "echo", label: "echo", defaultModel: "echo", configured: true, via: "local" };

function picker(props: Partial<ModelPickerProps> = {}) {
  const calls = { onSelect: vi.fn(), onSelectModel: vi.fn(), onKeep: vi.fn(), onLogin: vi.fn(), onCancel: vi.fn() };
  const element = (more: Partial<ModelPickerProps> = {}) => (
    <ModelPicker theme={defaultTuiTheme} options={[openai, anthropic, groq, echo]} columns={100} terminalRows={40} env={{ HOME: "/nowhere" }} {...calls} {...props} {...more} />
  );
  const view = render(element());
  const frame = () => view.lastFrame() ?? "";
  return { ...view, ...calls, frame, again: (more: Partial<ModelPickerProps>) => view.rerender(element(more)), sees: (text: string) => vi.waitFor(() => expect(frame()).toContain(text)) };
}
const lines = (frame: string): readonly string[] => rowsInFrame(frame).map((line) => line.trim()).filter(Boolean);
const marked = (frame: string): string => lines(frame).find((line) => line.startsWith("❯"))?.replace("❯ ", "") ?? "";
const at = (frame: string, text: string): number => lines(frame).findIndex((line) => line.includes(text));

describe("modelPickerAction", () => {
  it("moves within the list, takes with Enter or a digit, and leaves with Esc", () => {
    expect(modelPickerAction("", { escape: true }, 0, 3)).toEqual({ kind: "cancel" });
    expect(modelPickerAction("3", {}, 0, 3)).toEqual({ kind: "select", index: 2 });
    expect(modelPickerAction("4", {}, 0, 3)).toEqual({ kind: "noop" });
    expect(modelPickerAction("", { return: true }, 1, 3)).toEqual({ kind: "select", index: 1 });
    expect(modelPickerAction("", { downArrow: true }, 0, 3)).toEqual({ kind: "move", delta: 1 });
    expect(modelPickerAction("j", {}, 2, 3)).toEqual({ kind: "noop" });
    expect(modelPickerAction("k", {}, 0, 3)).toEqual({ kind: "noop" });
  });
});

describe("the list of models", () => {
  it("has the models that work now, by name, and no company that is not connected", () => {
    const { frame } = picker();
    expect(frame()).toContain("Choose a model");
    expect(marked(frame())).toMatch(new RegExp(`^${modelSaid(openai.defaultModel)} `, "u"));
    expect(frame()).not.toContain("Anthropic");
    expect(frame()).not.toContain("Groq");
    expect(frame()).not.toContain("echo");
    expect(lines(frame()).at(-2)).toBe("Connect another account or service");
    expect(frame()).not.toMatch(/[●○]/u);
  });

  it.each([[60, 20], [80, 24], [221, 61]])("groups proxy models with pins and places custom-name row above fuzzy hits at %ix%i", async (columns, terminalRows) => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-pinned-models-"));
    try {
      const models = ["alpha", "beta", "quartz-vision-42"].map(id => ({ id, provider: "shop", pinned: id === "quartz-vision-42" }));
      writeFileSync(path.join(home, "models.json"), JSON.stringify({
        providers: { shop: { baseUrl: "http://127.0.0.1:8317/v1" } }, models,
      }));
      const { frame, stdin, sees, onSelectModel } = picker({
        columns, terminalRows, env: { OMEGA_HOME: home }, options: [own("shop", "alpha"), openai],
        currentModel: "alpha", currentVendor: "shop",
      });
      expect(marked(frame())).toMatch(/alpha.*shop.*proxy.*now/u);
      expect(at(frame(), "pinned")).toBe(at(frame(), "alpha") + 1);
      expect(frame().split("\n").length).toBeLessThanOrEqual(terminalRows - 6);
      for (const line of lines(frame())) expect(line.length).toBeLessThanOrEqual(columns);
      stdin.write("qzv42");
      await sees("Search: qzv42");
      expect(frame()).toContain("Use the name qzv42");
      expect(at(frame(), "Use the name qzv42")).toBeLessThan(at(frame(), "quartz-vision-42"));
      expect(marked(frame())).toBe("");
      stdin.write("\r");
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(onSelectModel).not.toHaveBeenCalled();
      stdin.write(DOWN);
      await vi.waitFor(() => expect(marked(frame())).toContain("Use the name qzv42"));
      stdin.write(DOWN);
      stdin.write(DOWN);
      await vi.waitFor(() => expect(marked(frame())).toContain("quartz-vision-42"));
      stdin.write("\r");
      await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("shop", "quartz-vision-42"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("keeps a deprecated model currently in use at the very top ahead of live models", () => {
    const { frame } = picker({
      columns: 120,
      terminalRows: 80,
      options: [openai, echo],
      currentVendor: "openai",
      currentModel: "gpt-5.3-codex",
    });
    const rendered = frame();
    expect(marked(rendered)).toMatch(/GPT 5\.3 Codex.*deprecated.*now/u);
    const firstModelLine = lines(rendered).findIndex((line) => line.startsWith("❯ ") || line.includes("now"));
    expect(at(rendered, "GPT 5.3 Codex")).toBe(firstModelLine);
    // Non-current deprecated models still stay below live models:
    expect(at(rendered, "gpt-4o")).toBeGreaterThan(at(rendered, "GPT 5.6"));
  });

  it("the one in use stands first, marked and named; Enter on it changes nothing", async () => {
    const { frame, stdin, onKeep, onSelectModel } = picker({ currentVendor: "openai", currentModel: "gpt-4o" });
    expect(marked(frame())).toMatch(/^gpt-4o .* now$/u);
    stdin.write("\r");
    await vi.waitFor(() => expect(onKeep).toHaveBeenCalledWith("openai", "gpt-4o"));
    expect(onSelectModel).not.toHaveBeenCalled();
  });

  it("offers only models that can chat", () => {
    const { frame } = picker({ options: [own("shop", "gpt-image-2.5"), own("mall", "gpt-6.3-astra")], terminalRows: 60 });
    expect(frame()).toContain("GPT 6.3 Astra");
    expect(frame()).not.toContain("gpt-image-2.5");
  });

  it("Down and Enter take another model of the same account", async () => {
    const { stdin, frame, onSelectModel } = picker({ options: [own("one", "gpt-6.3"), own("two", "gpt-5.5")] });
    expect(marked(frame())).toMatch(/^GPT 6\.3 +one/u); // two accounts, so each line names its own
    stdin.write(DOWN);
    await vi.waitFor(() => expect(marked(frame())).toMatch(/^GPT 5\.5 +two/u));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("two", "gpt-5.5"));
  });

  it("typing finds a model by its name over all accounts, the working one before one that needs a key", async () => {
    const { stdin, frame, sees, onSelectModel } = picker({ options: [groq, anthropic, own("local-18317", anthropic.defaultModel)] });
    stdin.write(anthropic.defaultModel);
    await sees("needs a key");
    expect(marked(frame())).toMatch(new RegExp(`^${modelSaid(anthropic.defaultModel)} +local-18317$`, "u"));
    expect(at(frame(), "❯")).toBeLessThan(at(frame(), "needs a key"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("local-18317", anthropic.defaultModel));
  });

  it("typing finds a company that is not connected, and Enter asks for what is missing", async () => {
    const { stdin, frame, sees, onSelect } = picker();
    stdin.write("groq");
    await sees("needs a key");
    expect(marked(frame())).toMatch(/^Groq +needs a key/u);
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith("groq"));
  });

  it("a name that no list has can be used with an account, but not by Enter alone", async () => {
    const { stdin, sees, frame, onSelectModel, onLogin } = picker();
    stdin.write("brand-new-model-9\r");
    await sees("Use the name brand-new-model-9");
    expect(frame()).not.toContain("❯");
    expect(onSelectModel).not.toHaveBeenCalled();
    expect(onLogin).not.toHaveBeenCalled();
    stdin.write(DOWN);
    await vi.waitFor(() => expect(marked(frame())).toMatch(/^Use the name/u));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("openai", "brand-new-model-9"));
  });

  it("the last line opens the ways to connect, also while something is searched", async () => {
    const { stdin, frame, onLogin } = picker({ options: [own("one", "gpt-6.3")] });
    stdin.write("zz9");
    await vi.waitFor(() => expect(frame()).toContain("Search: zz9"));
    stdin.write(UP);
    await vi.waitFor(() => expect(marked(frame())).toBe("Connect another account or service"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
  });

  it("Esc leaves without a change", async () => {
    const { stdin, onCancel } = picker();
    stdin.write(ESC);
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  });

  it("with nothing connected there is one thing to do", async () => {
    const { frame, stdin, onLogin } = picker({ options: [anthropic, groq, echo] });
    expect(frame()).toContain("None is connected yet.");
    expect(marked(frame())).toBe("Connect a model");
    stdin.write("\r");
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
  });

  it("lets Omega choose, and looks for new models without closing", async () => {
    const onSelectAuto = vi.fn();
    const onRefresh = vi.fn(async () => "model list updated: +2 new (gpt-7, o9)");
    const { stdin, frame, sees } = picker({ options: [own("one", "gpt-6.3")], onSelectAuto, onRefresh });
    stdin.write(DOWN);
    stdin.write(DOWN);
    await vi.waitFor(() => expect(marked(frame())).toBe("Look for new models"));
    stdin.write("\r");
    await sees("+2 new");
    expect(onRefresh).toHaveBeenCalledOnce();
    stdin.write(UP);
    await vi.waitFor(() => expect(marked(frame())).toBe("Let Omega choose the model each time"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelectAuto).toHaveBeenCalledOnce());
  });

  it("the speed stands below the lines of before, and every one of these is where it was: from above with Down, from below with Up", async () => {
    const calls = { onSelectAuto: vi.fn(), onSpeed: vi.fn(), onRefresh: vi.fn(async () => "") };
    const speed = { on: false, says: "", short: "faster, at 2x the price" };
    const { stdin, frame } = picker({ options: [own("one", "gpt-6.3")], speed, ...calls });
    const before = ["GPT 6.3", "Let Omega choose the model each time", "Look for new models", "Connect another account or service"];
    const isMarked = (text: string) => vi.waitFor(() => expect(marked(frame())).toContain(text));
    for (const line of before) {
      await isMarked(line);
      stdin.write(DOWN);
    }
    await isMarked("Speed: Standard  Enter changes to Fast: faster, at 2x the price");
    expect(calls.onSpeed).not.toHaveBeenCalled();
    stdin.write("\r");
    await vi.waitFor(() => expect(calls.onSpeed).toHaveBeenCalledWith(true));
    stdin.write(DOWN);
    await isMarked("GPT 6.3");
    for (const line of [...before].reverse()) {
      stdin.write(UP);
      await isMarked(line);
    }
    expect(calls.onSelectAuto).not.toHaveBeenCalled();
  });

  it("the marked model of an account, for a first start without the list: the newest its key can use, and none where nothing can be marked", () => {
    const shop = { options: [openai, own("anthropic", "claude-opus-5-6")], env: { HOME: "/nowhere" } };
    expect(markedModelOf({ ...shop, account: "anthropic" })).toBe("claude-opus-5-6");
    expect(markedModelOf({ ...shop, account: "openai", listed: ["gpt-4o", "gpt-6.3-astra", "whisper-1"] })).toBe("gpt-6.3-astra");
    expect(markedModelOf({ ...shop, account: "openai", listed: ["whisper-1"] })).toBeUndefined();
    expect(markedModelOf({ ...shop, account: "groq" })).toBeUndefined();
    // The model that was asked for at the start is taken where the account has it, and is no reason to take another where it does not.
    const wished = { ...shop, account: "openai", currentVendor: "openai", currentModel: "gpt-4o" };
    expect(markedModelOf({ ...wished, listed: ["gpt-4o", "gpt-6.3-astra"] })).toBe("gpt-4o");
    expect(markedModelOf({ ...wished, listed: ["gpt-6.3-astra"] })).toBeUndefined();
  });

  it("after an account was connected: only its models, and no other line", () => {
    const { frame } = picker({ options: [openai, own("shop", "gpt-6.3")], account: "shop" });
    expect(frame()).toContain("Choose a model");
    expect(marked(frame())).toBe("GPT 6.3");
    expect(frame()).not.toContain("Connect another account or service");
    expect(frame()).not.toContain(openai.defaultModel);
  });

  it("a model that managed settings do not allow, or that the account does not have, is found but not offered", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-list-policy-"));
    try {
      const file = path.join(dir, "managed.json");
      writeFileSync(file, JSON.stringify({ models: { allowlist: ["gpt-4o"] } }));
      setManagedSettingsSystemPathForTests(file);
      setProviderListedModels({ openai: ["gpt-4o"] }, {});
      const { frame, stdin, sees, onSelectModel } = picker();
      expect(marked(frame())).toMatch(/^gpt-4o/u);
      expect(frame()).not.toContain(openai.defaultModel);
      stdin.write(openai.defaultModel);
      await sees("not allowed by your company");
      stdin.write("\r");
      await sees(`Model "${openai.defaultModel}" is not permitted by managed policy`); // the whole rule, on Enter
      expect(onSelectModel).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([24, 20])("fits into a terminal of %s rows with every line reachable", async (terminalRows) => {
    const { frame, stdin } = picker({ terminalRows, columns: 80 });
    const all = modelsForVendor("openai", openai.defaultModel).length;
    expect(all).toBeGreaterThan(20);
    expect(frame().split("\n").length).toBeLessThanOrEqual(terminalRows - 6);
    for (let i = 0; i < 25; i += 1) stdin.write(DOWN);
    await vi.waitFor(() => expect(marked(frame())).not.toMatch(new RegExp(`^${modelSaid(openai.defaultModel)} `, "u")));
    expect(frame().split("\n").length).toBeLessThanOrEqual(terminalRows - 6);
    expect(frame()).toContain("Enter chooses · Esc back");
  });
});

describe("words of the list", () => {
  it("the last line says whether something is connected", () => {
    expect(connectProviderRowLabel([openai])).toBe("Connect another account or service");
    expect(connectProviderRowLabel([anthropic, echo])).toBe("Connect a model");
  });
  it("says what a model costs where the person pays by the token, and nowhere else", async () => {
    const key = picker({ columns: 120 });
    expect(key.frame()).toMatch(/Prices are for a million tokens/u);
    expect(marked(key.frame())).toMatch(/ \$[\d.]+ in, \$[\d.]+ out$/u);
    const signedIn = picker({ options: [{ ...openai, authMode: "oauth", defaultModel: "gpt-6-sol" }] });
    expect(signedIn.frame()).not.toContain("$");
    const ownServer = picker({ env: { HOME: "/nowhere", OPENAI_BASE_URL: "http://127.0.0.1:9/v1" } });
    expect(ownServer.frame()).not.toContain("$");
  });

  it("says what a person should know about a model", () => {
    expect(modelRowNotes({ isNew: true, isDeprecated: true })).toEqual(["new", "deprecated"]);
    expect(modelRowNotes({ managedPolicyReason: "ask your admin" })).toEqual(["not allowed by your company"]);
    expect(modelRowNotes({})).toEqual([]);
  });
});

describe("what a person sees in the whole list", () => {
  it("has the models of before right behind the one in use, the latest first", () => {
    const { frame } = picker({
      options: [own("shop", "kimi-k3"), openai],
      currentVendor: "openai",
      currentModel: openai.defaultModel,
      used: [`openai:${openai.defaultModel}`, "shop:kimi-k3"],
    });
    const rows = lines(frame()).filter((line) => / now *$|kimi-k3/u.test(line));
    expect(rows[0]).toMatch(/ now *$/u);
    expect(at(frame(), "kimi-k3")).toBe(lines(frame()).findIndex((line) => / now$/u.test(line)) + 1);
  });

  it("says which model its service does not have, and offers another one", () => {
    const { frame } = picker({ options: [own("shop", "gpt-9")], account: "shop", openedItself: true, currentVendor: "shop", currentModel: "gpt-9", listed: ["gpt-9", "gpt-5.5", "gpt-4o"], refused: ["gpt-9"] });
    expect(frame()).toContain("shop does not have GPT 9 for you.");
    expect(marked(frame())).toMatch(/^GPT 5\.5/u);
    expect(lines(frame()).filter((line) => line.includes("GPT 9"))).toHaveLength(1);
  });

  it("says whose a found model is when other companies have it too", async () => {
    const view = picker({ options: [openai, anthropic] });
    expect(marked(view.frame())).not.toContain("OpenAI");
    view.stdin.write("gpt-6");
    await view.sees("Search: gpt-6");
    expect(marked(view.frame())).toMatch(/ OpenAI {2}\$/u);
  });

  it("sorts custom proxy models right near the top above legacy Anthropic models and surfaces custom refresh results", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-proxy-sort-"));
    try {
      writeFileSync(
        path.join(home, "providers.json"),
        JSON.stringify({
          providers: [
            {
              id: "my-proxy",
              label: "My Proxy",
              kind: "openai-compatible",
              baseUrl: "http://127.0.0.1:8317/v1",
              apiKeyEnv: "MY_PROXY_KEY",
              defaultModel: "local-coder-70b",
              models: ["local-coder-70b", "custom-pro-1"],
            },
          ],
        }),
      );
      const env = { OMEGA_HOME: home, MY_PROXY_KEY: "k" };
      const anthropicConnected: TuiModelOption = { ...anthropic, configured: true, via: "env" };
      const proxyOpt: TuiModelOption = {
        vendor: "my-proxy",
        label: "My Proxy",
        defaultModel: "local-coder-70b",
        configured: true,
        via: "env",
      };
      const onRefresh = vi.fn(async () => "model list updated: +0 new\nLoaded 2 models from my-proxy\n  models.dev ok");
      const { frame, stdin, sees } = picker({
        columns: 120,
        terminalRows: 45,
        env,
        options: [anthropicConnected, proxyOpt, echo],
        currentVendor: "anthropic",
        currentModel: VENDOR_PROFILES.anthropic.defaultModel,
        onRefresh,
      });
      const rendered = frame();
      expect(rendered).toContain("local-coder-70b");
      expect(rendered).toContain("[proxy]");
      const activeIdx = at(rendered, "now");
      const proxyIdx = at(rendered, "local-coder-70b");
      const olderAnthropicIdx = lines(rendered).findIndex(
        (line, idx) => idx > activeIdx && line.includes("Anthropic") && !line.includes("now"),
      );
      expect(proxyIdx).toBeGreaterThan(activeIdx);
      expect(olderAnthropicIdx).toBeGreaterThan(proxyIdx);
      // Clicking "Look for new models" shows the custom proxy refresh result instead of only "+0 new".
      stdin.write(UP);
      stdin.write(UP);
      await vi.waitFor(() => expect(marked(frame())).toBe("Look for new models"));
      stdin.write("\r");
      await sees("Loaded 2 models from my-proxy");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
