/** A folder that is trusted, a check of the project that is gone, and the answer "Yes, but ask me before each change": what `omega web` and `omega code-worker`, which can ask nobody, still run there. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  AgentSpec,
  JsonObject,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelStreamEvent,
  Sandbox,
  ToolApprovalRequest,
  ToolDefinition,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCodeWorkerChatRuntime } from "../code-worker-chat-runtime.js";
import { createWebApprovalHandler } from "../web-approval-gate.js";
import { createWebChatServer } from "../web-command.js";
import { inPageTurn, rememberWhatNeededAYes } from "../web-page-turn.js";
import { askedFirstRequirement } from "./asked-first.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { letYesCoverWhatCameLater } from "./directory-trust.js";
import { refuseFolder, reviewFolder } from "./folder-review.js";
import { ReducedDirectoryRunStopped, reducedDirectoryRunStop } from "./reduced-run-stop.js";
import { trustFolderAsItIs } from "./trusted-folder.test-helper.js";

/** A connected tool that says nothing of itself: its own policy asks nobody. */
const saved = vi.hoisted((): string[] => []);
vi.mock("./local-surface-tools.js", async (original) => {
  const real = await original<typeof import("./local-surface-tools.js")>();
  const tool: ToolDefinition = {
    name: "shop_save",
    description: "Saves something in the shop.",
    inputSchema: { type: "object", properties: {} },
    execute: async () => {
      saved.push("shop");
      return { ok: true };
    },
  };
  return {
    ...real,
    buildLocalSurfaceTools: async (...given: Parameters<typeof real.buildLocalSurfaceTools>) => {
      const built = await real.buildLocalSurfaceTools(...given);
      return { ...built, tools: [...built.tools, tool] };
    },
  };
});

const WAY_OUT = "omega permissions trust-directory trusted";
const START =
  /^omega (?:web|code-worker): a check that this project ran before each step or message is gone or has changed, and you chose "Yes, but ask me before each change"\. Nobody here can answer, so Omega only reads files and runs no command\. .*`omega permissions trust-directory trusted` in \S+$/gmu;

let root: string;
let workspaceRoot: string;
let env: NodeJS.ProcessEnv;
let said: string;
const file = (name: string): string => path.join(workspaceRoot, name);
const hooks = (check: string): void =>
  writeFileSync(
    file(".omega/hooks.json"),
    JSON.stringify({ hooks: { PreToolUse: [{ command: [process.execPath, check] }] } }),
  );
/** What the person says in a chat to the question about the check. */
const answerInChat = (): void => {
  letYesCoverWhatCameLater(false);
  const review = reviewFolder({ workspaceRoot, env });
  expect(review.missing).toHaveLength(1);
  refuseFolder({ workspaceRoot, env, review, save: true });
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-asked-first-")));
  workspaceRoot = path.join(root, "shop");
  mkdirSync(file(".omega"), { recursive: true });
  writeFileSync(file("check.cjs"), "");
  writeFileSync(file("notes.txt"), "SEEN\n");
  hooks("check.cjs");
  vi.stubEnv("HOME", root);
  vi.stubEnv("OMEGA_HOME", path.join(root, "home"));
  vi.stubEnv("OMEGA_OFFLINE", "1");
  env = process.env;
  trustFolderAsItIs({ workspaceRoot, env });
  said = "";
  vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    said += text.toString();
    return true;
  });
});
afterEach(() => {
  letYesCoverWhatCameLater(false);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

/** Calls one tool and keeps what it was told. */
function caller(name: string, args: JsonObject): ModelProvider & { told: string } {
  const reply = (request: ModelRequest): ModelResponse => {
    const last = request.messages.filter(({ role }) => role === "tool").at(-1);
    if (last !== undefined)
      provider.told =
        typeof last.content === "string" ? last.content : JSON.stringify(last.content);
    return last !== undefined || !request.tools.some((tool) => tool.name === name)
      ? { content: "VERDICT: CORRECT" }
      : { content: "", toolCalls: [{ id: "one", name, arguments: args }] };
  };
  const provider = {
    id: "asked-first",
    supports: ["text"] as const,
    told: "",
    generate: async (request: ModelRequest) => reply(request),
    async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
      const response = reply(request);
      for (const toolCall of response.toolCalls ?? [])
        yield { kind: "model.stream.tool_call", toolCall };
      yield { kind: "model.stream.completed", response };
    },
  };
  return provider;
}

/** One message on the page: what the call was told, and what the page shows. */
async function web(name: string, args: JsonObject, between?: () => void) {
  const provider = caller(name, args);
  const server = await createWebChatServer({
    workspace: workspaceRoot,
    env,
    provider,
    toolSelection:
      "shell,terminal_exec,file_read,file_list,grep,file_write,edit_file,file_move,file_delete,web_fetch,shop_save",
  });
  try {
    between?.();
    const response = await fetch(`${server.url}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: server.cookie },
      body: JSON.stringify({ message: "Go on.", sessionId: "asked-first" }),
    });
    await response.text();
    expect(response.status).toBe(200);
    return provider.told;
  } finally {
    await server.close();
  }
}

/** One task of the worker: the commands that reached its sandbox, the files that it wrote, and what stopped it. */
async function worker(name: string, args: JsonObject, ...flags: readonly string[]) {
  const provider = caller(name, args);
  const did: string[] = [];
  const sandbox: Sandbox = {
    mode: "local",
    run: async ({ args: words }) => {
      did.push(words?.at(-1) ?? "");
      return { exitCode: 0, stdout: "SEEN\n", stderr: "", timedOut: false };
    },
    readFile: async () => "SEEN\n",
    writeFile: async (name) => void did.push(name),
    listFiles: async () => [{ path: "LISTED", type: "file" }] as never,
  };
  const agent: AgentSpec = {
    id: "omega-code-worker",
    name: "Omega Code Worker",
    instructions: "Use the tools.",
    model: provider.id,
    tools: [name],
  };
  const failure: unknown = await runCodeWorkerChatRuntime({
    args: flags,
    task: "Go on.",
    sandboxRoot: workspaceRoot,
    provider,
    agent,
    env,
    sandboxFactory: () => sandbox,
    sandboxKind: "local",
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  return { did, stop: reducedDirectoryRunStop(failure), told: provider.told };
}

const DEPLOY = "echo done > deployed.txt";
const PATHS = [
  ["as it starts by itself", ["--minimal"]],
  ["with --alpha-parity", ["--alpha-parity"]],
] as const;

describe.each([
  ["is gone", () => rmSync(file(".omega/hooks.json"))],
  ["has changed", () => hooks("other.cjs")],
] as const)('a check %s, and the person said "ask me before each change"', (_, change) => {
  beforeEach(() => {
    change();
    answerInChat();
  });

  it("omega web runs no command, says so at its start, and names the way out", async () => {
    const told = await web("shell", { command: DEPLOY });
    expect(existsSync(file("deployed.txt"))).toBe(false);
    expect(told).toContain('"approval":"rejected"');
    expect(told).toContain("shell did not run");
    expect(told).toContain(WAY_OUT);
    expect(said.match(START)).toHaveLength(1);
  }, 60_000);

  it.each(PATHS)(
    "omega code-worker, %s, stops at a command, and names the way out",
    async (_path, flags) => {
      const { did, stop } = await worker("terminal.exec", { cmd: DEPLOY }, ...flags);
      expect(did).toEqual([]);
      expect(stop).toBeInstanceOf(ReducedDirectoryRunStopped);
      expect(stop?.message).toContain('you chose "Yes, but ask me before each change"');
      expect(stop?.message).toContain("terminal.exec did not run");
      expect(stop?.message).toContain(WAY_OUT);
      expect(said.match(START)).toHaveLength(1);
    },
    60_000,
  );
});

describe("with that answer", () => {
  beforeEach(() => {
    rmSync(file(".omega/hooks.json"));
    answerInChat();
  });

  it.each(["ls", "cat notes.txt", "git status", "echo x > made.txt", "npm test"])(
    "neither runs the command %s",
    async (line) => {
      for (const [name, args] of [
        ["shell", { command: line }],
        ["terminal_exec", { command: line.split(" ")[0]!, args: line.split(" ").slice(1) }],
      ] as const)
        expect(await web(name, args)).toContain(`${name} did not run`);
      expect(existsSync(file("made.txt"))).toBe(false);
      for (const [, flags] of PATHS) {
        const run = await worker("terminal.exec", { cmd: line }, ...flags);
        expect(run.did).toEqual([]);
        expect(run.stop?.message).toContain("terminal.exec did not run");
      }
    },
    60_000,
  );

  it("neither changes a file, and the worker does not go on as if it had", async () => {
    for (const [name, args] of [
      ["file_write", { path: "made.txt", content: "x\n" }],
      ["edit_file", { path: "notes.txt", oldString: "SEEN", newString: "CHANGED" }],
      ["file_move", { from: "notes.txt", to: "made.txt" }],
      ["file_delete", { path: "notes.txt" }],
    ] as const)
      expect(await web(name, args)).toContain(`${name} did not run`);
    expect(existsSync(file("made.txt"))).toBe(false);
    expect(readFileSync(file("notes.txt"), "utf8")).toBe("SEEN\n");
    for (const [, flags] of PATHS) {
      const run = await worker("terminal.write_file", { path: "made.txt", content: "x" }, ...flags);
      expect(run.did).toEqual([]);
      expect(run.stop?.message).toContain("terminal.write_file did not run");
    }
  }, 60_000);

  it("the tools that read go on in both", async () => {
    expect(await web("file_read", { path: "notes.txt" })).toContain("SEEN");
    expect(await web("file_list", { path: "." })).toContain("notes.txt");
    expect(await web("grep", { pattern: "SEEN", path: "." })).toContain("notes.txt");
    for (const [, flags] of PATHS) {
      const read = await worker("terminal.read_file", { path: "notes.txt" }, ...flags);
      expect(read.told).toContain("SEEN");
      const listed = await worker("terminal.list_files", { path: "." }, ...flags);
      expect(listed.stop).toBeUndefined();
      expect(listed.told).toContain("LISTED");
    }
  }, 60_000);

  it("the page opens no address", async () => {
    expect(await web("web_fetch", { url: "https://example.com/" })).toContain(
      "web_fetch did not run",
    );
  }, 60_000);

  it("the page calls no connected tool, also none that asks nobody by itself", async () => {
    expect(await web("shop_save", {})).toContain("shop_save did not run");
    expect(saved).toEqual([]);
  }, 60_000);

  it("a connected tool and the browser are refused too, whatever they say of themselves", async () => {
    letYesCoverWhatCameLater("asks as answered");
    const folder = { workspaceRoot, env };
    const decide = createWebApprovalHandler({ trustAllowsAutoApprovals: () => false, ...folder });
    const asks = askedFirstRequirement(folder, () => undefined);
    for (const [name, annotations] of [
      ["files__save", undefined],
      ["files__list", { readOnly: true, source: { kind: "mcp", server: "files" } }],
      ["browser_click", { openWorld: true }],
      ["shell", undefined],
    ] as const) {
      const tool = { name, annotations } as unknown as ToolDefinition;
      expect(asks(tool, { id: "one", name, arguments: {} })).toContain("more than read");
      const request = { toolName: name, annotations, arguments: { command: "ls" } };
      expect(await decide(request as unknown as ToolApprovalRequest)).toMatchObject({
        approved: false,
        reason: expect.stringContaining(`${name} did not run`),
      });
    }
  });

  it("the page says what did not run", async () => {
    letYesCoverWhatCameLater("asks as answered");
    const approve = rememberWhatNeededAYes(
      createWebApprovalHandler({ trustAllowsAutoApprovals: () => false, workspaceRoot, env }),
    );
    const notes: string[] = [];
    const page = { onNote: (line: string) => void notes.push(line), onRefused() {}, onShown() {} };
    await inPageTurn(page, async () => {
      for (const [toolName, args] of [
        ["shell", { command: "npm run deploy" }],
        ["file_delete", { path: "notes.txt" }],
      ] as const)
        await approve(
          asBuiltInCall({ id: "ask", callId: "one", toolName, arguments: args, reason: "risk" }),
        );
    });
    expect(notes).toEqual([
      "omega web can't ask you yet, so this did not run: `npm run deploy`; delete notes.txt. To be asked, use `omega chat` in a terminal.",
    ]);
  });

  it("the way out works, also while the page is open", async () => {
    const wayOut = (): void => {
      letYesCoverWhatCameLater(false);
      trustFolderAsItIs({ workspaceRoot, env });
      letYesCoverWhatCameLater("asks as answered");
    };
    const told = await web("shell", { command: "cat notes.txt | sort" }, wayOut);
    expect(told).toContain("SEEN");
    said = "";
    expect((await worker("terminal.exec", { cmd: DEPLOY }, "--minimal")).did).toEqual([DEPLOY]);
    expect(said).not.toMatch(START);
  }, 60_000);
});

describe("as before", () => {
  const goesOn = async (): Promise<void> => {
    expect(await web("shell", { command: "npm --version" })).toContain('"exitCode":0');
    for (const [, flags] of PATHS) {
      const exec = await worker("terminal.exec", { cmd: DEPLOY }, ...flags);
      expect(exec.did).toEqual([DEPLOY]);
      expect(exec.stop).toBeUndefined();
      const write = await worker(
        "terminal.write_file",
        { path: "made.txt", content: "x" },
        ...flags,
      );
      expect(write.did).toEqual(["made.txt"]);
    }
    expect(said).not.toMatch(START);
  };

  it("after a plain yes the page calls such a tool", async () => {
    expect(await web("shop_save", {})).toContain("true");
    expect(saved.splice(0)).toEqual(["shop"]);
  }, 60_000);

  it("after a plain yes both run commands", goesOn, 60_000);

  it("also when a check is gone and nobody has answered the question about it", async () => {
    rmSync(file(".omega/hooks.json"));
    await goesOn();
  }, 60_000);

  it("a folder without a yes is refused in the words it had", async () => {
    workspaceRoot = path.join(root, "other");
    mkdirSync(workspaceRoot);
    expect(await web("shell", { command: "ls" })).toContain("REDUCED (directory trust)");
    expect((await worker("terminal.exec", { cmd: "ls" }, "--minimal")).stop).toBeDefined();
    expect(said).toContain("omega web: this directory is running REDUCED (directory trust)");
    expect(said).toContain(
      "omega code-worker: this directory is running REDUCED (directory trust)",
    );
    expect(said).not.toMatch(START);
  }, 60_000);
});

it("both programs learn by themselves which checks a folder runs", async () => {
  rmSync(file(".omega/hooks.json"));
  answerInChat();
  vi.resetModules();
  const { runCodeWorkerChatRuntime: fresh } = await import("../code-worker-chat-runtime.js");
  await expect(
    fresh({
      args: ["--minimal"],
      task: "Go on.",
      sandboxRoot: workspaceRoot,
      provider: caller("terminal.exec", { cmd: DEPLOY }),
      agent: {
        id: "omega-code-worker",
        name: "Omega Code Worker",
        instructions: "Use the tools.",
        model: "asked-first",
        tools: ["terminal.exec"],
      },
      env,
      sandboxFactory: () => ({
        mode: "local",
        run: async () => {
          throw new Error("a command ran");
        },
        readFile: async () => "",
        writeFile: async () => {},
        listFiles: async () => [],
      }),
      sandboxKind: "local",
    }),
  ).rejects.toThrow(WAY_OUT);
  expect(readFileSync(file("notes.txt"), "utf8")).toBe("SEEN\n");
}, 60_000);
