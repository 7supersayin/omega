/** What the host program forbids holds for every way to run a tool, and for every address that a page leads to. */
import { afterEach, describe, expect, it } from "vitest";
import { createHttpWebFetchPort, type ToolDefinition, ToolRegistry } from "./index.js";
import { createFetchUrlTool } from "./fetch-url-tool.js";
import { runNestedToolCall } from "./nested-tool-call.js";

interface Rules {
  refusesCall?: (
    toolName: string,
    input: unknown,
  ) => string | undefined | Promise<string | undefined>;
  refusesRedirect?: (to: string, from: string) => string | undefined | Promise<string | undefined>;
}
const host = (globalThis as Record<symbol, unknown>)[Symbol.for("omega.tools.host-rules")] as Rules;
afterEach(() => {
  delete host.refusesCall;
  delete host.refusesRedirect;
});

const ran: string[] = [];
const tool = (name: string): ToolDefinition => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: { path: { type: "string" } } },
  execute: async () => {
    ran.push(name);
    return "ran";
  },
});

describe("a call that the host forbids", () => {
  it("does not run in a registry, and the reason is its error; other calls run", async () => {
    ran.splice(0);
    const registry = new ToolRegistry().register(tool("file_read")).register(tool("grep"));
    host.refusesCall = (name, input) =>
      name === "file_read" && (input as { path?: string }).path === "a"
        ? "The company forbids it."
        : undefined;
    expect(await registry.execute("file_read", { path: "a" }, {} as never)).toMatchObject({
      ok: false,
      content: null,
      error: "The company forbids it.",
    });
    expect(await registry.execute("file_read", { path: "b" }, {} as never)).toMatchObject({
      ok: true,
    });
    expect(await registry.execute("grep", {}, {} as never)).toMatchObject({ ok: true });
    expect(ran).toEqual(["file_read", "grep"]);
  });

  it("does not run inside another tool either", async () => {
    ran.splice(0);
    host.refusesCall = () => "The company forbids it.";
    const inner = tool("file_read");
    const outcome = await runNestedToolCall(undefined, inner, {}, async (args) =>
      inner.execute(args, {} as never),
    );
    expect(outcome).toEqual({ ok: false, refused: true, error: "The company forbids it." });
    expect(ran).toEqual([]);
  });
});

it("a host that has to read its rules first answers later, and nothing runs until then", async () => {
  ran.splice(0);
  host.refusesCall = async (name) => (name === "file_read" ? "The company forbids it." : undefined);
  const registry = new ToolRegistry().register(tool("file_read")).register(tool("grep"));
  expect(await registry.execute("file_read", { path: "a" }, {} as never)).toMatchObject({
    ok: false,
    error: "The company forbids it.",
  });
  expect(await registry.execute("grep", {}, {} as never)).toMatchObject({ ok: true });
  const inner = tool("file_read");
  expect(
    await runNestedToolCall(undefined, inner, {}, async (args) => inner.execute(args, {} as never)),
  ).toMatchObject({ refused: true });
  expect(ran).toEqual(["grep"]);
});

describe("a page that leads to another address", () => {
  const visited: string[] = [];
  /** `/a` leads to `/b`, and that to `/c`. */
  const port = () => {
    visited.splice(0);
    return createHttpWebFetchPort({
      dnsLookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
      nativeRequestImpl: async ({ url }) => {
        visited.push(url.pathname);
        const next = { "/a": "/b", "/b": "https://other.example/c" }[url.pathname];
        return next === undefined
          ? new Response("<p>the page</p>", { headers: { "content-type": "text/html" } })
          : new Response(null, { status: 302, headers: { location: next } });
      },
      env: {},
    });
  };

  it("is held against the rules at each step, before anything is sent there", async () => {
    const asked: [string, string][] = [];
    host.refusesRedirect = (to, from) => {
      asked.push([to, from]);
      return to.includes("other.example") ? `Forbidden: ${to}` : undefined;
    };
    await expect(port().fetchPage("https://one.example/a")).rejects.toThrow(
      "Forbidden: https://other.example/c",
    );
    expect(visited).toEqual(["/a", "/b"]);
    expect(asked).toEqual([
      ["https://one.example/a", "https://one.example/a"],
      ["https://one.example/b", "https://one.example/a"],
      ["https://other.example/c", "https://one.example/a"],
    ]);
  });

  it("without a rule it goes where it leads, as before", async () => {
    expect((await port().fetchPage("https://one.example/a")).url).toBe("https://other.example/c");
    expect(visited).toEqual(["/a", "/b", "/c"]);
  });

  it("its text is not handed over when a browser ended at a forbidden address", async () => {
    host.refusesRedirect = async (to) => (to.includes("other.example") ? "Forbidden." : undefined);
    const withBrowser = createHttpWebFetchPort({
      fetchImpl: async () =>
        new Response(
          '<html><body><div id="root"></div><script src="/a.js"></script></body></html>',
          { headers: { "content-type": "text/html" } },
        ),
      browserOpen: async () => ({
        url: "https://other.example/c",
        title: "t",
        text: "the page",
        truncated: false,
      }),
    });
    await expect(withBrowser.fetchPage("https://one.example/a")).rejects.toThrow("Forbidden.");
  });
});

it("each step of fetch_url is asked about before curl goes there, the first one too", async () => {
  const went: string[] = [];
  const sandbox = {
    root: "/",
    run: async ({ args = [] }: { args?: readonly string[] }) => {
      went.push(String(args[3]));
      const next =
        {
          "https://one.example/a": "https://two.example/b",
          "https://two.example/b": "https://other.example/c",
        }[String(args[3])] ?? "";
      return {
        exitCode: 0,
        stdout: "",
        stderr: `\n${args.at(-1)} ${next === "" ? 200 : 302} 93.184.216.34 ${next}\n`,
      };
    },
  };
  const fetchUrl = createFetchUrlTool({
    fetchUrlResolve: async () => [{ address: "93.184.216.34", family: 4 }],
    maxOutputChars: 1_000,
    timeoutMs: 5_000,
    cwd: "/",
    bashCommandFlag: "-c",
  });
  const get = async (url: string) => fetchUrl.execute({ url }, { sandbox } as never);
  host.refusesRedirect = (to) => (to.includes("other.example") ? `Forbidden: ${to}` : undefined);
  await expect(get("https://one.example/a")).rejects.toThrow("Forbidden: https://other.example/c");
  expect(went).toEqual(["https://one.example/a", "https://two.example/b"]);
  await expect(get("https://other.example/x")).rejects.toThrow(
    "Forbidden: https://other.example/x",
  );
  expect(went).toHaveLength(2);
});
