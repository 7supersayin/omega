import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultModelForVendor } from "../connect/backend.js";
import { catalogModelIdsForVendor } from "../connect/models-dev.js";
import { choiceWords } from "./ended-access.js";
import { costBeside } from "./other-models.js";
import { endedModelQuestion } from "./refused-default.js";

const managed = vi.hoisted(() => ({ allowlist: undefined as readonly string[] | undefined }));
vi.mock("./managed-settings.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./managed-settings.js")>()),
  checkManagedModelPolicy: (_settings: unknown, model: string) => ({
    allowed: managed.allowlist === undefined || managed.allowlist.includes(model),
  }),
}));
afterEach(() => {
  managed.allowlist = undefined;
});

const env = { OMEGA_MODELS_DEV_REFRESH: "0" };
const failed = (model: string, status: number, body: unknown): Error =>
  new Error(`Model provider ${model} failed: ${status} ${JSON.stringify(body)}`);
const ended = (model: string): Error =>
  failed(model, 404, {
    error: { message: `The model \`${model}\` has been deprecated`, code: "model_not_found" },
  });
const ask = (provider: string, model: string, isAccount = false, error = ended(model)) =>
  endedModelQuestion(error, { model, provider, env }, isAccount);

describe("the question after a provider has ended the model of the chat", () => {
  it("says that the default costs more, and leaves the mark to the other line", () => {
    const next = defaultModelForVendor("openai");
    expect(costBeside("openai", next, "gpt-4.1-mini")).toBe(", which costs more");
    const question = ask("openai", "gpt-4.1-mini");
    expect(question).toEqual({
      vendor: "openai",
      sentence: "OpenAI has ended gpt-4.1-mini.",
      short: "OpenAI ended the model",
      title: "",
      choices: [
        {
          kind: "go-on",
          label: `Go on with ${next}, which costs more`,
          vendor: "openai",
          model: next,
          insteadOfEnded: "may be dearer",
        },
        { kind: "choose-model", label: "Choose another model" },
      ],
    });
    // The line above the card says that the message is kept.
    expect(question?.choices.map((choice) => choiceWords(choice, 1))).toEqual([
      `Go on with ${next}, which costs more`,
      "Choose another model",
    ]);
  });

  it("says nothing about the price of a default that costs no more, and marks it", () => {
    const next = defaultModelForVendor("openai");
    const dear = catalogModelIdsForVendor("openai").find(
      (id) => id !== next && costBeside("openai", next, id) === "",
    );
    expect(dear).toBeDefined();
    expect(ask("openai", String(dear))?.choices[0]).toMatchObject({
      label: `Go on with ${next}`,
      insteadOfEnded: "no dearer",
    });
  });

  it("says that it may cost more when nobody here knows the price of the old model", () => {
    const next = defaultModelForVendor("google");
    expect(ask("google", "gemini-0.5-gone")?.choices[0]).toMatchObject({
      label: `Go on with ${next}, which may cost more`,
      insteadOfEnded: "may be dearer",
    });
  });

  it("says the same about the price to a person who is signed in, of the model that the account has", () => {
    const next = defaultModelForVendor("anthropic", "oauth");
    expect(ask("anthropic", "claude-haiku-4-5", true)).toMatchObject({
      sentence: "Anthropic has ended claude-haiku-4-5.",
      choices: [
        {
          label: `Go on with ${next}, which costs more`,
          model: next,
          insteadOfEnded: "may be dearer",
        },
        { label: "Choose another model" },
      ],
    });
    expect(ask("anthropic", "claude-gone-1", true)?.choices[0]).toMatchObject({
      label: `Go on with ${next}, which may cost more`,
      insteadOfEnded: "may be dearer",
    });
  });

  it("asks nothing when the provider only does not know the model, or another thing failed", () => {
    const unknown = failed("nope-1", 404, {
      error: { message: "The model `nope-1` does not exist", code: "model_not_found" },
    });
    expect(ask("openai", "nope-1", false, unknown)).toBeUndefined();
    const busy = failed("gpt-4.1", 503, { error: { message: "Overloaded" } });
    expect(ask("openai", "gpt-4.1", false, busy)).toBeUndefined();
  });

  it("asks nothing where no other model can be named", () => {
    const own = defaultModelForVendor("openai");
    expect(ask("openai", own)).toBeUndefined();
    expect(ask("azure", "my-deployment")).toBeUndefined();
    expect(ask("a-server-of-ones-own", "gone-1")).toBeUndefined();
    managed.allowlist = ["gpt-4.1"];
    expect(ask("openai", "gpt-4.1")).toBeUndefined();
    expect(ask("anthropic", "claude-gone-1", true)).toBeUndefined();
  });
});
