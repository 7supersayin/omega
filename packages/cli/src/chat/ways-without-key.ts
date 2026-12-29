import { suggestedOllamaModel } from "../connect/ollama-model-suggestion.js";
import type { ConnectVendor } from "../connect/store.js";

/**
 * The ways to a model for a person who has no key yet. Each way is one entry: its place in the list is its place on the screen, and
 * without its entry it is gone, here, in `omega setup` and in the line of a run without a person.
 */
export interface WayWithoutKey {
  readonly id: string;
  readonly name: string;
  /** What it costs and what it asks for, in one honest sentence. */
  readonly says: string;
  /** Where the key is made, or where the program comes from. */
  readonly page: string;
  readonly vendor: ConnectVendor;
  /** The model that an account without credit can use, where the first one of the company is a paid one. */
  readonly model?: string;
  /** No key: a program on this computer, and what loads a model into it. */
  readonly command?: string;
}

/** The same model that Omega names when Ollama runs and has none: the largest one that fits this computer. */
const ollama = suggestedOllamaModel("http://localhost:11434");

export const WAYS_WITHOUT_KEY: readonly WayWithoutKey[] = [
  {
    id: "google",
    name: "Google AI Studio",
    says: "Free with a Google account. Google may use what you send.",
    page: "https://aistudio.google.com/apikey",
    vendor: "google",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    says: "Free models with an account, 50 requests a day.",
    page: "https://openrouter.ai/settings/keys",
    vendor: "openrouter",
    model: "openrouter/free",
  },
  {
    id: "ollama",
    name: "Ollama",
    says: `Free on your own computer. ${ollama.note.split(",")[0]}.`,
    page: "https://ollama.com/download",
    vendor: "ollama",
    command: `ollama pull ${ollama.model}`,
  },
];

/** The name of the row that leads to them. */
export const NO_KEY_YET = "I have no key yet";
export const NO_KEY_TITLE = "Ways to a model without paying";

export const wayWithoutKey = (
  id: string,
  ways: readonly WayWithoutKey[] = WAYS_WITHOUT_KEY,
): WayWithoutKey | undefined => ways.find((way) => way.id === id);

/** The last line for a run without a person: a page where a free key is made, when there is one. */
export function noKeyLine(ways: readonly WayWithoutKey[] = WAYS_WITHOUT_KEY): string {
  const way = ways.find(({ command }) => command === undefined);
  return way === undefined ? "" : ` No key yet? ${way.name} gives a free one: ${way.page}`;
}
