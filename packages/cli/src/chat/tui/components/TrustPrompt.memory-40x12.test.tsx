import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { buildTrustCeremony } from "../../directory-trust.js";
import { OTHERS_MEMORY, waitsForYes } from "../../trust-answer-kept.js";
import { resolveTuiTheme } from "../theme.js";
import { TrustPrompt } from "./TrustPrompt.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("TrustPrompt memory notice at 40x12 and 80x24", () => {
  it("shows a whole sentence with zero truncation at 40x12 and full notice at 80x24", () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-trust-mem40-"));
    const home = path.join(root, "omega-home");
    const project = path.join(root, "shop");
    dirs.push(root);
    mkdirSync(path.join(project, ".omega"), { recursive: true });
    writeFileSync(path.join(project, ".omega", "memory.json"), "{\"omegaMemoryEncrypted\":1}");
    writeFileSync(path.join(project, ".omega", "memory.json.key"), "ab".repeat(32));
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, OMEGA_HOME: home };
    const waits = waitsForYes(project, env);
    expect(waits.memory).toBe(OTHERS_MEMORY);

    const ceremony = buildTrustCeremony({ workspaceRoot: project, homeDir: root });
    const small = render(
      <TrustPrompt
        theme={resolveTuiTheme("dark")}
        ceremony={ceremony}
        columns={40}
        rows={12}
        opensOn="reduced"
        loosens={waits.memory}
        onDecide={() => {}}
      />
    );
    try {
      const frame = small.lastFrame() ?? "";
      expect(frame).toContain("Its memory may not be yours.");
      expect(frame).not.toContain("Its .omega/memory.json is not…");
      expect(frame).not.toContain("Its memory is not known to be…");
    } finally {
      small.unmount();
    }

    const normal = render(
      <TrustPrompt
        theme={resolveTuiTheme("dark")}
        ceremony={ceremony}
        columns={80}
        rows={24}
        opensOn="reduced"
        loosens={waits.memory}
        onDecide={() => {}}
      />
    );
    try {
      const frame = normal.lastFrame() ?? "";
      expect(frame.replace(/\s+/gu, " ")).toContain(OTHERS_MEMORY);
    } finally {
      normal.unmount();
    }
  });
});
