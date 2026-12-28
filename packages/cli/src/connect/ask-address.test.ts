import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { askAddress, findServer, headersFor, kindOf } from "./ask-address.js";
import { isServerAddress, isServiceAddress } from "./service-address.js";

const KEY = ["made", "up", "proxy", "key"].join("-");
let home = "";
let servers: http.Server[] = [];
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-ask-address-"));
});
afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
  servers = [];
  rmSync(home, { recursive: true, force: true });
});
const io = () => ({ env: { HOME: home, OMEGA_HOME: path.join(home, ".omega") } });

interface Asked {
  readonly at: string;
  readonly bearer: boolean;
  readonly apiKey: boolean;
  readonly body: string;
}

/** A proxy with its list below `/v1` that knows the given chat paths and takes the key in the given places. */
async function proxy(
  paths: readonly string[],
  takes: readonly ("bearer" | "x-api-key")[] = ["bearer", "x-api-key"],
): Promise<{ readonly url: string; readonly asked: Asked[] }> {
  const asked: Asked[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += String(part)));
    request.on("end", () => {
      const bearer = request.headers.authorization === `Bearer ${KEY}`;
      const apiKey = request.headers["x-api-key"] === KEY;
      asked.push({ at: `${request.method} ${request.url}`, bearer, apiKey, body });
      const answer = (status: number, said: unknown): void => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(said));
      };
      if (!((bearer && takes.includes("bearer")) || (apiKey && takes.includes("x-api-key"))))
        return answer(401, { error: "no" });
      if (request.url === "/v1/models")
        return answer(200, { data: [{ id: "claude-opus-5-6" }, { id: "team-model" }] });
      return paths.includes(request.url ?? "")
        ? answer(400, { error: "a model is missing" })
        : answer(404, { error: "no such path" });
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}
const at = (baseUrl: string, more: object = {}) => ({ id: "proxy", baseUrl, key: KEY, ...more });

describe("a model server says how it is talked to", () => {
  it.each([
    ["both ways", ["/v1/chat/completions", "/v1/messages"], "openai-compatible"],
    ["only the way of OpenAI", ["/v1/chat/completions"], "openai-compatible"],
    ["only the way of Anthropic", ["/v1/messages"], "anthropic"],
    ["neither path: it stays the usual way", [], "openai-compatible"],
  ])("%s", async (_name, paths, kind) => {
    const { url, asked } = await proxy(paths);
    const answer = await askAddress(at(`${url}/v1`), io());
    expect(answer).toMatchObject({ ok: true, kind });
    // Nothing that a server could answer with a model, and so bill, was sent.
    expect(asked.filter(({ at: where }) => where.startsWith("POST")).every(({ body }) => body === "{}")).toBe(true);
  });

  it("one that takes no bearer token is asked the way of Anthropic", async () => {
    const { url } = await proxy(["/v1/messages"], ["x-api-key"]);
    expect(await askAddress(at(`${url}/v1`), io())).toMatchObject({ ok: true, kind: "anthropic" });
  });

  it("a known kind is asked in its own way only", async () => {
    const { url, asked } = await proxy(["/v1/messages"]);
    expect(await askAddress(at(`${url}/v1`, { kind: "anthropic" }), io())).toMatchObject({ ok: true });
    expect(asked).toEqual([{ at: "GET /v1/models", bearer: false, apiKey: true, body: "" }]);
  });

  it("a wrong key is a refusal with its status, whichever way it was sent", async () => {
    const { url } = await proxy(["/v1/chat/completions"]);
    const answer = await askAddress({ ...at(`${url}/v1`), key: "another" }, io());
    expect(answer).toMatchObject({ ok: false, status: 401 });
    expect(JSON.stringify(answer)).not.toContain("another");
  });

  it("an address without a path is tried with /v1 first", async () => {
    const { url } = await proxy(["/v1/chat/completions"]);
    expect(await findServer(at(url), io())).toMatchObject({ baseUrl: `${url}/v1`, answer: { ok: true } });
  });

  it("nobody there", async () => {
    const answer = await askAddress(at("http://127.0.0.1:9/v1"), io());
    expect(answer).toMatchObject({ ok: false, isUnreachable: true });
    expect(await kindOf(at("http://127.0.0.1:9/v1"), io())).toBe("openai-compatible");
  });

  it("the person's own header goes with it and wins", () => {
    expect(headersFor("openai-compatible", KEY, { "X-Team": "blue" })).toEqual({
      authorization: `Bearer ${KEY}`,
      "X-Team": "blue",
    });
    expect(headersFor("openai-compatible", "")).toEqual({});
  });
});

describe("an address where a name or a key is expected", () => {
  it.each(["http://127.0.0.1:8317", "127.0.0.1:8317/v1", "https://llm.example.com/v1", "https://llm.example.com:4000", "https://api.example.com/anthropic"])(
    "%s is one of a model server",
    (text) => expect(isServerAddress(text)).toBe(true),
  );
  it.each(["https://github.com/acme/repo", "look at http://127.0.0.1:3000", "openai", `https://me:${KEY}@llm.example.com/v1`, `https://llm.example.com/v1?key=${KEY}`, "localhost"])(
    "%s is none",
    (text) => expect(isServerAddress(text)).toBe(false),
  );
  it("a page is an address all the same where a server was asked for", () =>
    expect(isServiceAddress("https://github.com/acme/repo")).toBe(true));
});
