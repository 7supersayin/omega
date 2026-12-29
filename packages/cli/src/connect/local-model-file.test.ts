/** A model is free under a cost limit only when a known local server names its file and that file is on this disk. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runsOnThisComputer } from "./local-model-file.js";

let disk: string;
let blob: string;
beforeEach(() => {
  disk = mkdtempSync(path.join(tmpdir(), "omega-local-model-"));
  blob = path.join(disk, "sha256-made-up");
  writeFileSync(blob, "weights");
});
afterEach(() => rmSync(disk, { recursive: true, force: true }));

/** A server that answers these paths, and what it was asked. */
function server(answers: Readonly<Record<string, unknown>>, baseUrl = "http://127.0.0.1:9/v1") {
  const asked: string[] = [];
  const ask = (model: string, env: Record<string, string> = {}) =>
    runsOnThisComputer({
      baseUrl,
      model,
      env,
      fetch: (async (url: string) => {
        const { pathname } = new URL(url);
        asked.push(pathname);
        return pathname in answers
          ? Response.json(answers[pathname])
          : new Response("{}", { status: 404 });
      }) as unknown as typeof fetch,
    });
  return { ask, asked };
}
const ollama = (shown: object, listed: object = {}) => ({
  "/api/tags": { models: [{ name: "qwen3:8b", ...listed }, { name: "llama3.2:latest" }] },
  "/api/show": shown,
});

describe("a model runs on this computer", () => {
  it("when Ollama names its file and the file is here", async () => {
    const { ask } = server(ollama({ modelfile: `# made\nFROM ${blob}\nTEMPLATE x\n` }));
    expect(await ask("qwen3:8b")).toBe(true);
    expect(await ask("llama3.2")).toBe(true);
  });

  it("when llama.cpp names its file and the file is here", async () => {
    const props = { default_generation_settings: { n_ctx: 1 }, model_path: blob };
    expect(await server({ "/props": props }).ask("any name")).toBe(true);
  });

  it("when LM Studio lists it and its folder has the file", async () => {
    const folder = path.join(disk, "models", "lmstudio-community", "Qwen2.5-7B-Instruct-GGUF");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "q4.gguf"), "weights");
    const row = { id: "qwen2.5-7b-instruct", publisher: "lmstudio-community" };
    const { ask } = server({ "/api/v0/models": { data: [row] } });
    expect(await ask("qwen2.5-7b-instruct", { LMSTUDIO_HOME: disk })).toBe(true);
    expect(await ask("qwen2.5-7b-instruct", { LMSTUDIO_HOME: path.join(disk, "none") })).toBe(
      false,
    );
  });

  it("when vLLM names a folder or a model of Hugging Face that is here", async () => {
    const vllm = (root: string) => ({
      "/v1/models": { data: [{ id: "m", owned_by: "vllm", root }] },
    });
    const inHub = async (name: string) => await server(vllm(name)).ask("m", { HF_HUB_CACHE: disk });
    // A folder of that name is on many computers: what counts is the model in it.
    for (const folder of [disk, path.join(disk, "none"), path.parse(disk).root])
      expect(await server(vllm(folder)).ask("m")).toBe(false);
    const kept = path.join(disk, "models--meta--llama-3", "snapshots", "0a1b");
    mkdirSync(kept, { recursive: true });
    expect(await inHub("meta/llama-3")).toBe(false);
    for (const folder of [disk, kept]) {
      writeFileSync(path.join(folder, "model-00001-of-00002.safetensors"), "weights");
      expect(await server(vllm(folder)).ask("m")).toBe(false); // weights without the settings
      writeFileSync(path.join(folder, "config.json"), "{}");
      expect(await server(vllm(folder)).ask("m")).toBe(true);
    }
    expect(await inHub("meta/llama-3")).toBe(true);
    expect(await inHub("meta/other")).toBe(false);
    writeFileSync(path.join(disk, "m.gguf"), "weights");
    expect(await server(vllm(path.join(disk, "m.gguf"))).ask("m")).toBe(true);
    expect(await server(vllm(path.join(disk, "other.gguf"))).ask("m")).toBe(false);
  });

  it("is not known when the server does not answer", async () => {
    const silent = (async () => {
      throw new Error("no connection");
    }) as unknown as typeof fetch;
    const question = { baseUrl: "http://127.0.0.1:9", model: "m", fetch: silent };
    expect(await runsOnThisComputer(question)).toBeUndefined();
  });
});

describe("a model on a local address does not run here", () => {
  it.each<[string, object, object?]>([
    [
      "the list says another host answers",
      { modelfile: "FROM BLOB" },
      { remote_host: "https://ollama.com:443" },
    ],
    [
      "the model says another host answers",
      { modelfile: "FROM BLOB", remote_model: "gpt-oss:120b" },
    ],
    [
      "the file is not on this disk, as behind a tunnel",
      { modelfile: "FROM /srv/ollama/blobs/sha256-other" },
    ],
    ["one of its files is missing", { modelfile: "FROM BLOB\nFROM /srv/ollama/adapter" }],
    ["it names no file", { modelfile: "FROM gpt-oss:120b-cloud" }],
    ["it says nothing", {}],
  ])("when Ollama has it and %s", async (_why, shown, listed) => {
    const real = JSON.parse(
      JSON.stringify(shown).replaceAll("BLOB", blob.replaceAll("\\", "\\\\")),
    );
    expect(await server(ollama(real, listed)).ask("qwen3:8b")).toBe(false);
  });

  it("when its name ends in cloud, whatever the server says", async () => {
    const answers = {
      "/api/tags": { models: [{ name: "gpt-oss:120b-cloud" }] },
      "/api/show": { modelfile: `FROM ${blob}` },
    };
    expect(await server(answers).ask("gpt-oss:120b-cloud")).toBe(false);
  });

  it("when a proxy lists it, as LiteLLM and CLIProxyAPI do", async () => {
    const listed = { data: [{ id: "gpt-6", object: "model", owned_by: "openai" }] };
    expect(await server({ "/v1/models": listed }).ask("gpt-6")).toBe(false);
  });

  it("when llama.cpp's file is not on this disk", async () => {
    const props = { default_generation_settings: {}, model_path: "/srv/models/m.gguf" };
    expect(await server({ "/props": props }).ask("m")).toBe(false);
  });

  it("when the address is another computer's, which is not even asked", async () => {
    for (const address of ["http://192.168.1.20:11434", "https://example.com/v1", "no address"]) {
      const { ask, asked } = server(ollama({ modelfile: `FROM ${blob}` }), address);
      expect(await ask("qwen3:8b")).toBe(false);
      expect(asked).toEqual([]);
    }
  });

  it("stops immediately on HTTP 401/403 instead of spamming /props and /api/v0/models", async () => {
    const asked: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      asked.push(new URL(String(input)).pathname);
      return new Response("unauthorized", { status: 401 });
    };
    expect(await runsOnThisComputer({ baseUrl: "http://127.0.0.1:8317/v1", model: "m", fetch })).toBe(false);
    expect(asked).toEqual(["/api/tags"]);
  });
});
