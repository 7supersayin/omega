import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import React from "react";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectAddress } from "../../connect-address-command.js";
import { ChatApp } from "./App.js";
import { promptTakesEnter } from "./prompt-ready.test-helper.js";
import type { ChatTuiController, TuiStatus } from "./types.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const folder = (): string => {
  const made = mkdtempSync(path.join(tmpdir(), "omega-login-address-"));
  folders.push(made);
  return made;
};
const WORD = ["made", "up", "word", "0003"].join("-");
const status: TuiStatus = {
  vendor: "openai",
  model: "gpt-4o",
  providerId: "gpt-4o",
  sandbox: false,
  turn: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  costPriced: true,
  bgTasks: 0,
  busy: false,
  statusLabel: "ready",
};
const controller: ChatTuiController = {
  start: async (handlers) =>
    handlers.onStatus({ busy: false, statusLabel: "ready", sessionReady: true }),
  submit: () => {},
  interrupt: () => {},
  resolveApproval: () => {},
  selectModel: () => {},
  switchModel: async () => ({
    ok: true,
    vendor: "openai",
    model: "gpt-4o",
    providerId: "gpt-4o",
    liveRebound: true,
  }),
  invalidateCredentials: async () => ({ invalidatedActive: true }),
  stop: () => {},
};
const packed = (text: string): string => text.replace(/[\s│┃|]/gu, "");
const filesBelow = (dir: string): string =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
        .join("\n")
    : "";

describe("/login <address> with more than an address in it", { timeout: 60_000 }, () => {
  it.each([
    `/login https://me:${WORD}@llm.example.com/v1`,
    `/login https://llm.example.com/v1?api_key=${WORD}`,
  ])("%s asks for the key of the server, and shows and keeps the address alone", async (submit) => {
    const home = folder();
    const inst = render(
      React.createElement(ChatApp, {
        controller,
        initialStatus: status,
        workspaceRoot: folder(),
        env: { OMEGA_HOME: home, HOME: home },
        fullscreen: true,
        initialSubmits: [{ text: submit }],
      }),
    );
    await vi.waitFor(
      () => expect(packed(inst.lastFrame() ?? "")).toContain(packed("The key for llm.example.com")),
      { timeout: 20_000 },
    );
    const seen = packed(inst.frames.join("\n"));
    expect(seen).toContain(packed("/login https://llm.example.com/v1"));
    expect(seen).not.toContain(WORD);
    inst.unmount();
    const kept = filesBelow(home);
    expect(kept).toContain("/login https://llm.example.com/v1");
    expect(kept).not.toContain(WORD);
  });
});

describe("a server without a key in the list of accounts", { timeout: 60_000 }, () => {
  it("whose answer does not end gets a line, and removed it is no longer what new chats use", async () => {
    let stalls = false;
    const server = http.createServer((request, response) => {
      request.resume();
      const isList = request.url === "/v1/models";
      response.writeHead(isList ? 200 : 400, { "content-type": "application/json" });
      if (isList && stalls) response.write('{"data":[');
      else response.end(isList ? JSON.stringify({ data: [{ id: "team-model" }] }) : "{}");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const name = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    const [home, project] = [folder(), folder()];
    const env: NodeJS.ProcessEnv = { OMEGA_HOME: home, HOME: home };
    const silent = { write: () => true };
    expect(
      await connectAddress(`http://${name}`, ["--id", "mine", "--keyless"], {
        env,
        cwd: project,
        stdout: silent,
        stderr: silent,
        ancestry: () => [],
      }),
    ).toBe(0);
    const settings = path.join(home, "config.json");
    expect(JSON.parse(readFileSync(settings, "utf8")).backend).toBe("mine");
    stalls = true;
    const mine = {
      vendor: "mine",
      model: "team-model",
      configured: true,
      authMode: "apiKey",
    } as const;
    const invalidateCredentials = vi.fn(async () => ({ invalidatedActive: true }));
    const inst = render(
      React.createElement(ChatApp, {
        controller: {
          ...controller,
          invalidateCredentials,
          modelOptionsNow: () => [mine] as never,
        },
        initialStatus: { ...status, vendor: "mine", model: "team-model", providerId: "team-model" },
        workspaceRoot: project,
        env,
        fullscreen: true,
        initialSubmits: [{ text: "/login" }],
      }),
    );
    const shows = async (words: string): Promise<void> =>
      await vi.waitFor(() => expect(packed(inst.lastFrame() ?? "")).toContain(packed(words)), {
        timeout: 20_000,
      });
    const choose = async (words: string): Promise<void> => {
      await shows(words);
      await promptTakesEnter();
      for (
        let step = 0;
        step < 8 && !new RegExp(`❯\\s*${words}`, "u").test(inst.lastFrame() ?? "");
        step += 1
      ) {
        inst.stdin.write("\u001b[B");
        await new Promise((done) => setTimeout(done, 60));
      }
      inst.stdin.write("\r");
    };
    try {
      await choose(name);
      await choose("Test it now");
      await shows(`${name} did not answer in time`);
      inst.stdin.write("/login");
      await promptTakesEnter();
      inst.stdin.write("\r");
      await choose(name);
      await choose("Remove it");
      await shows(`Removed ${name}`);
      expect(JSON.parse(readFileSync(settings, "utf8"))).not.toHaveProperty("backend");
      expect(invalidateCredentials).toHaveBeenCalledWith(["mine"]);
    } catch (error) {
      throw new Error(`${String(error)}\n${inst.lastFrame()}`);
    } finally {
      inst.unmount();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  });
});
