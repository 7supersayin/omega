import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  createSocietyRunLimiter,
  defineTool,
  OmegaRuntime,
  ProviderRegistry,
  runElasticSociety,
  ToolRegistry,
  type ModelProvider,
} from "@omega/core";
import { withChatProviderPace } from "./provider-pace.js";

const parents = 64;
const shards = 16;
const range = (count: number) => Array.from({ length: count }, (_, i) => i);
const input = (i: number) => `part ${i}: ${i * 17}\n`;
const expected = (start: number, count: number) =>
  range(count)
    .map((i) => input(start + i).toUpperCase())
    .join("");

it.each([64, 1024])(
  "joins real nested file tools with %i shared turns",
  async (width) => {
    const dir = await mkdtemp(join(tmpdir(), "omega-nested-"));
    const limiter = createSocietyRunLimiter(width);
    // Keep actual open files bounded even on hosts with a low descriptor limit.
    const files = createSocietyRunLimiter(32);
    const source = join(dir, "source");
    const count = parents * shards;
    let active = 0,
      peak = 0,
      done = 0,
      leaders = 0;
    const began = performance.now();
    const save = async (name: string, value: string) => {
      const file = join(dir, name);
      await writeFile(file, value, { flag: "wx" });
      return readFile(file, "utf8");
    };
    try {
      await writeFile(source, range(count).map(input).join(""));
      const provider: ModelProvider = withChatProviderPace(
        {
          id: "local-parts",
          supports: ["text"],
          async generate(request) {
            const agent = request.agent.id;
            const result = request.messages.find((message) => message.role === "tool");
            if (result === undefined)
              return {
                content: "",
                toolCalls: [{ id: agent, name: "process_part", arguments: { agent } }],
              };
            const payload = /data-([a-f0-9]+)/u.exec(JSON.stringify(result.content))?.[1];
            if (!payload)
              throw new Error(
                `Missing tool result for ${agent}: ${JSON.stringify(result.content).slice(0, 200)}`,
              );
            return { content: Buffer.from(payload, "hex").toString("utf8").trimEnd() };
          },
        },
        () => true,
        true,
        {},
        {},
      );
      const tool = defineTool({
        name: "process_part",
        description: "Transform one source line or join its assigned group",
        inputSchema: {
          type: "object",
          properties: { agent: { type: "string" } },
          required: ["agent"],
        },
        async execute(args) {
          const agent = String(args["agent"]);
          const n = Number(agent.split("-")[1]);
          let value: string;
          if (agent.startsWith("leaf-")) {
            active++;
            peak = Math.max(peak, active);
            try {
              value = await files.run(async () => {
                const line = (await readFile(source, "utf8")).split("\n")[n]!;
                return save(agent, line.toUpperCase() + "\n");
              });
              done++;
            } finally {
              active--;
            }
          } else {
            value = await team(n);
            leaders++;
          }
          return { payload: "data-" + Buffer.from(value).toString("hex") };
        },
      });
      const runtime = new OmegaRuntime({
        providers: new ProviderRegistry().register(provider),
        tools: new ToolRegistry().register(tool),
      });
      async function team(parent?: number): Promise<string> {
        let joined = "";
        const root = parent === undefined;
        const members = root ? parents : shards;
        const want = root ? expected(0, count) : expected(parent * shards, shards);
        const result = await runElasticSociety({
          ...(root ? { runLimiter: limiter } : {}),
          maxMembers: members,
          maxConcurrent: members,
          circuitBreakerRounds: 1,
          decomposeParallel: async () =>
            range(members).map((i) => ({
              id: root ? `lead-${i}` : `leaf-${parent * shards + i}`,
              subtask: "Process the assigned part",
            })),
          solveMember: async ({ id, subtask }, { signal }) => {
            const answer = await runtime.run(
              { id, name: id, instructions: subtask, model: provider.id, tools: [tool.name] },
              {
                input: subtask,
                sessionId: id,
                workspaceId: "parts",
                ...(signal ? { signal } : {}),
              },
            );
            if (typeof answer.content !== "string") throw new Error("Expected a text result");
            return answer.content;
          },
          collaborate: async (results) => {
            const text = results.map((r) => r.output + "\n").join("");
            if (results.length !== members || text !== want) throw new Error("Incomplete group");
            joined = await files.run(() => save(root ? "merged" : `group-${parent}`, text));
          },
          verify: async () => {
            if (joined !== want) throw new Error("Wrong file contents");
            return { passed: true };
          },
        });
        if (!result.accepted || result.rounds !== 1 || joined !== want)
          throw new Error(result.lastVerdict?.reason ?? "Join failed");
        return joined;
      }
      expect(await team()).toBe(expected(0, count));
      expect(await readFile(join(dir, "merged"))).toEqual(Buffer.from(expected(0, count)));
      expect((await readdir(dir)).length).toBe(count + parents + 2);
      expect([done, leaders, limiter.active(), limiter.waiting()]).toEqual([count, parents, 0, 0]);
      expect(peak).toBe(width);
      const wallMs = Math.round(performance.now() - began);
      const rssMiB = Math.ceil(process.resourceUsage().maxRSS / 1024);
      console.info({ width, leaders, done, peak, wallMs, rssMiB });
      expect(wallMs).toBeLessThan(30000);
      expect(rssMiB).toBeLessThan(2048);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  35000,
);
