import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { functionModel } from "@omega/core/testing";
import type { JsonObject, ToolDefinition } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCapabilityOperatingInstructions } from "./capability-operating-instructions/index.js";
import { createCooperativeDelegateSocietyTool } from "./delegate-society-wiring.js";
import { ChatLines } from "./request-lines.js";
import {
  MAX_SIBLING_MAP_CHARS,
  MAX_SIBLING_MAP_WRITERS,
  siblingMapForWriter,
  TASK_CONTRACT_DESCRIPTION,
  WRITING_TEAM_CRAFT_INSTRUCTIONS,
} from "./writing-team-guidance.js";
import { chatIn, write, writer } from "./writing-team.test-helper.js";

let folder = "";

beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-writers-guide-")));
  mkdirSync(path.join(folder, "src"));
  writeFileSync(path.join(folder, "src/main.js"), "export const start = 1;\n");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  rmSync(folder, { recursive: true, force: true });
});

describe("writing-team architecture contract, craft bar, and sibling map", () => {
  it("exposes shared contract guidance on delegate_to_society schema, description, and # Agents instructions", () => {
    const tool = createCooperativeDelegateSocietyTool({
      provider: functionModel({ id: "fixture", respond: () => "Done." }),
    });
    const props = tool.inputSchema.properties as Record<string, JsonObject>;
    expect(props.task?.description).toBe(TASK_CONTRACT_DESCRIPTION);
    expect(tool.description).toContain("complete shared contract in `task`");
    expect(tool.description).toContain("WebGL/WebGL2");
    expect(tool.description).toContain("never copy files to `/tmp`");
    expect(tool.description).toContain("`integrationIssues`");

    const prompt = chatCapabilityOperatingInstructions([
      { name: "run_task_tree" } as ToolDefinition,
      { name: "delegate_to_society" } as ToolDefinition,
    ]);
    expect(prompt).toContain(WRITING_TEAM_CRAFT_INSTRUCTIONS);
    expect(prompt).toContain("never list `~` or personal folders");
  });

  it("tells home-folder chats not to list personal directories like Desktop, Documents, or Downloads", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(homedir());
    const { theyRead } = await import("./named-parts.js");
    const text = theyRead();
    expect(text).toContain("Do not list or scan the home folder or personal folders");
    expect(text).toContain("Desktop");
  });

  it("builds a bounded sibling map for 2..32 writers and omits it for 1 or >32 writers", () => {
    expect(
      siblingMapForWriter({ id: "a" }, [{ id: "a", goal: "Solo", files: ["a.js"] }]),
    ).toBeUndefined();

    const small = [
      { id: "p1", goal: "Physics solver and collision", files: ["src/physics.js"] },
      { id: "p2", goal: "3D WebGL2 city renderer", files: ["src/renderer.js"] },
      { id: "p3", goal: "Vehicle steering and drift", files: ["src/vehicles.js"] },
    ];
    const mapForP1 = siblingMapForWriter({ id: "p1" }, small) ?? "";
    expect(mapForP1).toContain("src/renderer.js");
    expect(mapForP1).toContain("src/vehicles.js");
    expect(mapForP1).not.toContain("src/physics.js");
    expect(mapForP1.length).toBeLessThanOrEqual(MAX_SIBLING_MAP_CHARS);

    // Every static line prefix is registered with omegaWrote so ChatLines produces zero foreign hits
    const lines = new ChatLines();
    for (const part of small) {
      lines.say(part.goal);
      for (const file of part.files) lines.say(file);
    }
    expect(lines.foreignIn(mapForP1)).toEqual([]);

    const huge = Array.from({ length: MAX_SIBLING_MAP_WRITERS + 1 }, (_, i) => ({
      id: `p${i}`,
      goal: `Module ${i}`,
      files: [`src/m${i}.js`],
    }));
    expect(siblingMapForWriter({ id: "p0" }, huge)).toBeUndefined();
  });

  it("passes sibling file maps and quality instructions to parallel writers, and surfaces integrationIssues on mismatch", async () => {
    const promptsByPart = new Map<string, string>();
    const { call } = chatIn(folder, {
      level: "full-access",
      steps: (part, request) => {
        promptsByPart.set(part, JSON.stringify(request.messages));
        if (part === "physics") {
          return [write("src/physics.js", "export function stepPhysics(dt) { return dt; }\n")];
        }
        if (part === "vehicles") {
          return [
            write(
              "src/vehicles.js",
              'import { wrongExport } from "./physics.js";\nexport const drive = () => wrongExport(1);\n',
            ),
          ];
        }
        return [
          write(
            "src/renderer.js",
            'import { drive } from "./vehicles.js";\nexport function draw() { return drive(); }\n',
          ),
        ];
      },
    });

    const answer = await call([
      writer("physics", { goal: "Rigid-body physics engine", scope: ["src/physics.js"] }),
      writer("vehicles", { goal: "Drivable vehicle dynamics", scope: ["src/vehicles.js"] }),
      writer("renderer", { goal: "3D WebGL2 scene renderer", scope: ["src/renderer.js"] }),
    ]);

    // Each writer received the sibling files of the others and strict contract / no-stub guidance
    const vehiclesPrompt = promptsByPart.get("vehicles") ?? "";
    expect(vehiclesPrompt).toContain("src/physics.js");
    expect(vehiclesPrompt).toContain("src/renderer.js");
    expect(vehiclesPrompt).toContain("Follow the shared contract strictly");
    expect(vehiclesPrompt).toContain("never write stubs");

    // Static integration audit caught the mismatched import right in the tool result
    expect(answer).toMatchObject({
      ok: true,
      integrationIssues: [
        expect.objectContaining({
          kind: "missing-export",
          file: "src/vehicles.js",
          detail: expect.stringContaining("imports 'wrongExport' from './physics.js'"),
        }),
      ],
      next: expect.stringContaining("Fix every issue in `integrationIssues`"),
    });
    expect(String(answer.next)).toContain("never copy files to `/tmp`");
  });

  it("omits integrationIssues when all parallel modules integrate cleanly", async () => {
    const { call } = chatIn(folder, {
      level: "full-access",
      steps: (part) => {
        if (part === "physics") {
          return [write("src/physics.js", "export function stepPhysics(dt) { return dt; }\n")];
        }
        return [
          write(
            "src/vehicles.js",
            'import { stepPhysics } from "./physics.js";\nexport const drive = () => stepPhysics(1);\n',
          ),
        ];
      },
    });

    const answer = await call([
      writer("physics", { goal: "Physics engine", scope: ["src/physics.js"] }),
      writer("vehicles", { goal: "Vehicle dynamics", scope: ["src/vehicles.js"] }),
    ]);
    expect(answer).toMatchObject({ ok: true, files: { inTheFolder: 2 } });
    expect(answer).not.toHaveProperty("integrationIssues");
  });
});
