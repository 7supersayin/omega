/**
 * Whether a model runs on this computer, so that nobody is paid for its answers. An address on this computer is not enough:
 * Ollama passes some of its models on to its own cloud, a proxy such as LiteLLM or CLIProxyAPI to a paid provider, and a tunnel
 * ends on another computer. So a server that Omega knows has to name the file of the model, and that file has to be on this disk.
 */
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { ownField } from "../own-fields.js";
import { isLoopbackHost } from "./model-registry-overlay.js";
import { localServerHeaders } from "./served-context-window.js";

export interface LocalModelQuestion {
  /** The server's root, with or without `/v1`. */
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** The wait for all answers of the server together. */
const QUESTIONS_TIMEOUT_MS = 2_000;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown, key: string): string | undefined => {
  const found = ownField(record(value) ?? {}, key);
  return typeof found === "string" && found !== "" ? found : undefined;
};
const rows = (value: unknown, key: string): readonly unknown[] => {
  const found = ownField(record(value) ?? {}, key);
  return Array.isArray(found) ? found : [];
};

const isFile = async (file: string): Promise<boolean> =>
  path.isAbsolute(file) &&
  (await stat(file).then(
    (found) => found.isFile() && found.size > 0,
    () => false,
  ));
const GGUF = /\.gguf$/iu;
const WEIGHTS = /\.(?:gguf|safetensors|bin|pt|pth)$/iu;

/** Whether a model can start from this folder: a GGUF file, or weights with their settings. Another computer has folders of the same names. */
async function holdsWeights(folder: string): Promise<boolean> {
  const files = await readdir(folder).catch((): string[] => []);
  const isWhole = files.includes("config.json");
  for (const file of files)
    if (
      (GGUF.test(file) || (isWhole && WEIGHTS.test(file))) &&
      (await isFile(path.join(folder, file)))
    )
      return true;
  return false;
}

/**
 * Whether the model behind this address is a file on this disk that a known local server says it answers with. Undefined when
 * the server did not say it in time. Never throws.
 */
export async function runsOnThisComputer(
  question: LocalModelQuestion,
): Promise<boolean | undefined> {
  const { baseUrl, model } = question;
  try {
    if (!isLoopbackHost(new URL(baseUrl).hostname)) return false;
  } catch {
    return false;
  }
  const base = baseUrl.trim().replace(/\/+$/u, "");
  const root = base.replace(/\/v1$/u, "");
  const signal = AbortSignal.timeout(QUESTIONS_TIMEOUT_MS);
  let hasAnswered = false;
  let unauthorized = false;
  const ask = async (url: string, body?: Record<string, unknown>): Promise<unknown> => {
    if (unauthorized) return undefined;
    try {
      const response = await (question.fetch ?? fetch)(url, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...localServerHeaders(question),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "manual", // the key goes to this server only
        signal,
      });
      hasAnswered = true;
      if (response.status === 401 || response.status === 403) {
        unauthorized = true;
        return undefined;
      }
      return response.ok ? await response.json() : undefined;
    } catch {
      return undefined;
    }
  };
  if (await namesFileHere(question, base, root, ask)) return true;
  return hasAnswered && !signal.aborted ? false : undefined;
}

async function namesFileHere(
  question: LocalModelQuestion,
  base: string,
  root: string,
  ask: (url: string, body?: Record<string, unknown>) => Promise<unknown>,
): Promise<boolean> {
  const { model } = question;
  const named = (list: readonly unknown[], key: string): unknown =>
    list.find((row) => text(row, key) === model || text(row, key) === `${model}:latest`);

  // Ollama: the model is in its list, no other host answers for it, and its Modelfile starts from a file.
  const inOllama = named(rows(await ask(`${root}/api/tags`), "models"), "name");
  if (inOllama !== undefined) {
    if (/[:-]cloud$/iu.test(model)) return false;
    const shown = record(await ask(`${root}/api/show`, { model }));
    if (shown === undefined) return false;
    for (const row of [inOllama, shown])
      if (["remote_host", "remote_model"].some((key) => ownField(record(row)!, key) !== undefined))
        return false;
    const from = [...(text(shown, "modelfile") ?? "").matchAll(/^FROM[ \t]+(.+?)[ \t]*$/gmu)];
    const files = await Promise.all(
      from.map(([, file]) => isFile(file!.replace(/^"(.*)"$/u, "$1"))),
    );
    return files.length > 0 && files.every(Boolean);
  }

  // llama.cpp answers with one model, whatever name it is asked for.
  const props = await ask(`${root}/props`);
  if (record(ownField(record(props) ?? {}, "default_generation_settings")) !== undefined) {
    const file = text(props, "model_path");
    return file !== undefined && (await isFile(file));
  }

  // LM Studio names the publisher and the model, and keeps them in folders of these names.
  const inStudio = named(rows(await ask(`${root}/api/v0/models`), "data"), "id");
  if (inStudio !== undefined) {
    const env = question.env ?? process.env;
    const home = ownField(env, "LMSTUDIO_HOME") ?? path.join(homedir(), ".lmstudio");
    const publisher = text(inStudio, "publisher");
    return (
      publisher !== undefined && (await holdsModel(path.join(home, "models"), publisher, model))
    );
  }

  // vLLM names the folder it was started with, or the name of a model that Hugging Face's own folder keeps.
  const served = named(rows(await ask(`${base}/models`), "data"), "id");
  if (text(served, "owned_by") === "vllm") {
    const from = text(served, "root") ?? "";
    if (path.isAbsolute(from))
      return GGUF.test(from) ? await isFile(from) : await holdsWeights(from);
    const env = question.env ?? process.env;
    const cache =
      ownField(env, "HF_HUB_CACHE") ??
      path.join(ownField(env, "HF_HOME") ?? path.join(homedir(), ".cache", "huggingface"), "hub");
    return (
      /^[\w.-]+\/[\w.-]+$/u.test(from) &&
      (await oneHoldsWeights(path.join(cache, `models--${from.replace("/", "--")}`, "snapshots")))
    );
  }
  return false;
}

/** Whether a folder below this one, whose name passes, holds a model. */
async function oneHoldsWeights(
  parent: string,
  passes: (name: string) => boolean = () => true,
): Promise<boolean> {
  for (const name of await readdir(parent).catch((): string[] => []))
    if (passes(name) && (await holdsWeights(path.join(parent, name)))) return true;
  return false;
}

/** Whether LM Studio's folder has a model file for this id, `gemma-3-4b` or `google/gemma-3-4b`, under its publisher. */
async function holdsModel(models: string, publisher: string, model: string): Promise<boolean> {
  const plain = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "");
  const wanted = plain(model.split("/").at(-1)!.split("@")[0]!);
  if (wanted === "" || publisher !== path.basename(publisher) || publisher.startsWith("."))
    return false;
  return await oneHoldsWeights(path.join(models, publisher), (name) =>
    plain(name).includes(wanted),
  );
}
