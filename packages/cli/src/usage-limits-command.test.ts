import { describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("./chat/account-usage-limits.js", () => ({
  fetchAccountUsageLimits: fetchMock,
  formatAccountUsageLimitsText: (report: { account?: { provider?: string } }) =>
    `Usage provider: ${report.account?.provider ?? "unknown"}`,
}));

import { usageLimitsCommand } from "./usage-limits-command.js";

describe("usageLimitsCommand", () => {
  it("prints stable JSON and forwards refresh", async () => {
    const report = {
      session: {},
      account: { provider: "proxy" },
      rateLimits: { buckets: [] },
      fetchedAt: "2026-12-29T00:00:00.000Z",
    };
    fetchMock.mockResolvedValueOnce(report);
    let out = "";
    const code = await usageLimitsCommand(["--json", "--refresh"], {
      env: {},
      stdout: {
        write: (value) => {
          out += value;
          return true;
        },
      },
    });
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual(report);
    expect(fetchMock).toHaveBeenCalledWith(expect.objectContaining({ refresh: true, env: {} }));
  });

  it("supports limits alias text and rejects unknown flags", async () => {
    fetchMock.mockResolvedValueOnce({ account: { provider: "anthropic" } });
    let out = "";
    expect(
      await usageLimitsCommand([], {
        stdout: {
          write: (value) => {
            out += value;
            return true;
          },
        },
      }),
    ).toBe(0);
    expect(out).toContain("anthropic");
    let err = "";
    expect(
      await usageLimitsCommand(["--bad"], {
        stderr: {
          write: (value) => {
            err += value;
            return true;
          },
        },
      }),
    ).toBe(2);
    expect(err).toContain("Unknown option");
  });
});
