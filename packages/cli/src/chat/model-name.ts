/** `opus-5-6`, `sonnet-5`, `opus-5.6` at GitHub Copilot: a family with its version, and no date or addition that would make it another model. */
const CLAUDE = /^(?:claude-)?(opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:[-.](\d{1,2}))?$/u;
/** `gpt-6.3-astra`, `gemini-3.5-flash`: the maker's name, the version, and words. */
const WITH_VERSION = /^(gpt|gemini)-(\d+(?:\.\d+)?)((?:-[a-z]+)*)$/u;

const big = (word: string): string => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`;

/**
 * The same for an id that a gateway or a service writes with the company in front: `openai/gpt-6.2-sol` is `GPT 6.2 Sol`. One without a
 * known name stays whole, with its company: `mistral/large-9`.
 */
export function modelSaid(id: string): string {
  if (id === "openrouter/free") return "OpenRouter free"; // "free" alone would read like a price
  const bare = id.slice(id.indexOf("/") + 1);
  const name = modelName(bare);
  return name === bare ? id : name;
}

/** A model by its name, as people say it: `Opus 5.6`, `GPT 6.3 Astra`. An id that is not known to be one of these stays as it is. */
export function modelName(id: string): string {
  const claude = CLAUDE.exec(id);
  if (claude !== null)
    return `${big(claude[1]!)} ${claude[2]}${claude[3] === undefined ? "" : `.${claude[3]}`}`;
  const other = WITH_VERSION.exec(id);
  if (other === null) return id;
  const [, maker, version, words] = other;
  return [
    maker === "gpt" ? "GPT" : big(maker!),
    version,
    ...words!.split("-").filter(Boolean).map(big),
  ].join(" ");
}
