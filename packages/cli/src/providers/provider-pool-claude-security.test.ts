import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ModelProvider, ModelRequest } from "@omega/core";
import {
  claudeCodeChatEnv,
  claudeCodeProfileEnv,
  validateClaudeCodeConfigDir,
} from "../chat/claude-code-backend.js";
import { withQuotaAccountFallback } from "./quota-failover.js";
import type { ProviderAccount } from "./account.js";

const request = {
  agent: {},
  messages: [],
  tools: [],
  modalities: ["text"],
} as unknown as ModelRequest;

function account(id: string, configDir: string): ProviderAccount {
  return {
    id,
    providerId: "claude-code",
    label: id,
    authMethod: "oauth",
    scope: "local",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "active",
    provenance: "providers-v2",
    meta: { claudeConfigDir: configDir },
  };
}

function provider(id: string, generate: ModelProvider["generate"]): ModelProvider {
  return { id: `claude-code:${id}`, supports: ["text"], generate };
}

describe("Claude Code pooled profile security", () => {
  it("requires a private descendant of HOME and rejects symlinked parent components", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-claude-home-"));
    const outside = mkdtempSync(path.join(tmpdir(), "omega-claude-outside-"));
    try {
      const nested = path.join(home, "profiles", "work");
      const canonical = await validateClaudeCodeConfigDir(nested, { HOME: home });
      expect(canonical).toBe(nested);
      expect(statSync(canonical).mode & 0o777).toBe(0o700);
      await expect(validateClaudeCodeConfigDir(home, { HOME: home })).rejects.toThrow(
        /strictly contained/,
      );
      const linkParent = path.join(home, "linked");
      symlinkSync(outside, linkParent, "dir");
      await expect(
        validateClaudeCodeConfigDir(path.join(linkParent, "work"), { HOME: home }),
      ).rejects.toThrow(/symlink/);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("does not mutate ambient credentials when binding an isolated profile and strips Claude secrets", () => {
    const ambient = {
      HOME: "/home/operator",
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "must-not-reach-claude-profile",
      ANTHROPIC_AUTH_TOKEN: "must-not-reach-claude-profile",
      CLAUDECODE: "1",
    } as NodeJS.ProcessEnv;
    const profile = "/home/operator/.omega/claude-profiles/work";
    const bound = claudeCodeProfileEnv(ambient, profile);
    expect(bound).not.toBe(ambient);
    expect(bound.CLAUDE_CONFIG_DIR).toBe(profile);
    expect(ambient.CLAUDE_CONFIG_DIR).toBeUndefined();
    const clean = claudeCodeChatEnv(bound);
    expect(clean.CLAUDE_CONFIG_DIR).toBe(profile);
    expect(clean.PATH).toBe("/usr/bin");
    expect(clean.ANTHROPIC_API_KEY).toBeUndefined();
    expect(clean.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(clean.CLAUDECODE).toBeUndefined();
    expect(JSON.stringify(clean)).not.toContain("must-not-reach-claude-profile");
  });

  it("fails over to a fresh Claude profile after the first profile is rate limited", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-claude-pool-"));
    const firstDir = path.join(root, "first");
    const secondDir = path.join(root, "second");
    mkdirSync(firstDir, { recursive: true, mode: 0o700 });
    mkdirSync(secondDir, { recursive: true, mode: 0o700 });
    const marked = vi.fn();
    const verify = vi.fn(async () => true);
    try {
      const fallback = withQuotaAccountFallback({
        candidates: [
          {
            account: account("claude-first", firstDir),
            provider: provider(
              "first",
              vi.fn(async () => {
                throw Object.assign(new Error("too many requests"), {
                  status: 429,
                  retryAfterMs: 1000,
                });
              }),
            ),
          },
          {
            account: account("claude-second", secondDir),
            provider: provider(
              "second",
              vi.fn(async () => ({ content: "fresh profile used" })),
            ),
          },
        ],
        markExhausted: marked,
        verifyCredential: verify,
      });
      await expect(fallback.generate(request)).resolves.toEqual({ content: "fresh profile used" });
      expect(verify).toHaveBeenCalledWith("claude-first");
      expect(verify).toHaveBeenCalledWith("claude-second");
      expect(marked).toHaveBeenCalledWith("claude-first", expect.any(Number));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
