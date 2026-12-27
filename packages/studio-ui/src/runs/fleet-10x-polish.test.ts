import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const STUDIO_CSS = readFileSync(new URL("../theme/studio.css", import.meta.url), "utf8");
const RUNS_CSS = readFileSync(new URL("../runs/runs.css", import.meta.url), "utf8");
const SCHEDULES_TSX = readFileSync(new URL("../schedules/SchedulesPanel.tsx", import.meta.url), "utf8");
const DEPLOY_TSX = readFileSync(new URL("../app/DeployPanels.tsx", import.meta.url), "utf8");

describe("Fleet 10x Studio polish regressions", () => {
  it("wraps Schedules Refresh button in .sheet-actions so it never stretches full width in flex column", () => {
    expect(SCHEDULES_TSX).toMatch(/<div className="sheet-actions">\s*<button[^>]*onClick=\{refresh\}>Refresh<\/button>\s*<\/div>/);
  });

  it("suppresses the duplicate inner focus border on .json-field inside .composer-box", () => {
    expect(STUDIO_CSS).toContain(".composer-box .json-field:focus { border-color: var(--border-strong); box-shadow: none; }");
  });

  it("keeps Deploy stop confirmation buttons in a horizontal .deploy-actions row", () => {
    expect(DEPLOY_TSX).toContain('className="deploy-confirm"');
    expect(DEPLOY_TSX).toMatch(/<div className="deploy-actions">[\s\S]*?Keep it running/);
  });

  it("gives the word that says how a run stands its colour, and no sign of its own", () => {
    expect(RUNS_CSS).toContain('[data-status="succeeded"] > .runs-state { color: var(--success); }');
    expect(RUNS_CSS).toContain('[data-status="failed"] > .runs-state { color: var(--error); }');
    expect(RUNS_CSS).toMatch(/data-status="waiting"[^{]*> \.runs-state \{ color: var\(--warning\); \}/);
    expect(RUNS_CSS).not.toMatch(/data-status[^{]*::before/);
  });
});
