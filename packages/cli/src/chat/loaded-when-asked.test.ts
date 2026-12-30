/** Parts of the chat that are loaded when somebody asks for them give the same answers as the modules behind them. */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_MAINTAINER_COMMANDS, commandPaletteRecords } from "./command-palette.js";
import { maintainerSlashTokens } from "./tui/slash.js";

afterEach(() => vi.unstubAllEnvs());

describe("candidate resolution", () => {
  it("is loaded lazily by live-controller rather than imported eagerly at startup", () => {
    const source = readFileSync(new URL("./tui/live-controller.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(
      /import\s+(?!type\b)[^;]*from\s+["''']\.\.\/candidate-resolution\.js["''']/,
    );
    expect(source).toMatch(/await import\(["''']\.\.\/candidate-resolution\.js["''']\)/);
  });
});

describe("the host of an orchestration script", () => {
  it("refuses with its own reason when scripts are switched off, before anything is started", async () => {
    vi.stubEnv("OMEGA_ORCHESTRATION_SCRIPTS", "0");
    const { childProcessInterpreterHostLater } = await import(
      "./orchestration-script-host-later.js"
    );
    const { OrchestrationHostError } = await import("./orchestration-script-host.js");
    const host = childProcessInterpreterHostLater();
    expect(host.kind).toBe("child-process");
    const refused = await host
      .open({ script: "return 1;", args: null } as never)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(OrchestrationHostError);
    expect(refused).toMatchObject({ code: "scripts_disabled" });
  });
});

it("the records of a few commands are those of the whole list", async () => {
  const all = commandPaletteRecords([], { includeMaintainer: true });
  const few = commandPaletteRecords([], {
    includeMaintainer: true,
    only: CHAT_MAINTAINER_COMMANDS,
  });
  expect(few.length).toBeGreaterThan(5);
  expect(few).toEqual(all.filter(({ name }) => CHAT_MAINTAINER_COMMANDS.includes(name)));
  expect(await maintainerSlashTokens()).toEqual(
    [
      ...new Set(
        few.flatMap(({ name, aliases }) => [name, ...aliases]).map((token) => token.toLowerCase()),
      ),
    ].sort(),
  );
});
