import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  certainHomeSigns,
  expandHomeInCommand,
  expandHomeInPath,
  expandHomeSlashed,
  expandHomeToken,
  HOME_TOKEN_PREFIX,
  homePathPrefixes,
  homeSignAt,
} from "./home-signs.js";
import { goesOnInText } from "./goes-on.js";
import { shownPlace } from "./home-path.js";
import { foldersOfLine } from "./other-computer.js";
import { outsideWorkspacePathForWorkspace } from "./approval-gate.js";
import type { ToolApprovalRequest } from "@omega/core";

let home = "";
let ownUser = "";
let ownPasswdHome = "";
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-home-signs-")));
  mkdirSync(path.join(home, "work", "shop"), { recursive: true });
  writeFileSync(path.join(home, "work", "shop", "README.md"), "ok\n");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const info = userInfo();
  ownUser = info.username;
  ownPasswdHome = info.homedir;
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("canonical home-path resolution", () => {
  it("expands ~, ~/, $HOME, ${HOME}, and ~<own-user> consistently", () => {
    expect(expandHomeToken("~")).toBe(home);
    expect(expandHomeToken("~/work/shop")).toBe(path.join(home, "work", "shop"));
    expect(expandHomeToken("$HOME")).toBe(home);
    expect(expandHomeToken("$HOME/work/shop")).toBe(path.join(home, "work", "shop"));
    expect(expandHomeToken("${HOME}")).toBe(home);
    expect(expandHomeToken("${HOME}/work/shop")).toBe(path.join(home, "work", "shop"));
    expect(expandHomeToken(`~${ownUser}`)).toBe(ownPasswdHome);
    expect(expandHomeToken(`~${ownUser}/work/shop`)).toBe(path.join(ownPasswdHome, "work", "shop"));
    expect(expandHomeToken("~otheruser/work/shop")).toBeUndefined();
    expect(expandHomeToken("$HOMES/work")).toBeUndefined();
    expect(expandHomeInPath("~otheruser/work")).toBe("~otheruser/work");
  });

  it("expands home signs inside commands while respecting single quotes and word boundaries", () => {
    expect(expandHomeInCommand('cd "$HOME/work/shop" && ls ~/work')).toBe(
      `cd "${home}/work/shop" && ls ${home}/work`,
    );
    expect(expandHomeInCommand('sh "${HOME}/work/shop/rel.sh"')).toBe(
      `sh "${home}/work/shop/rel.sh"`,
    );
    expect(expandHomeInCommand(`sh ~${ownUser}/work/shop/rel.sh`)).toBe(
      `sh ${ownPasswdHome}/work/shop/rel.sh`,
    );
    expect(expandHomeInCommand("echo '$HOME/work' '~/work'")).toBe("echo '$HOME/work' '~/work'");
    expect(expandHomeInCommand("sh ~other/rel.sh && sh work~/rel.sh && sh $HOMES/rel.sh")).toBe(
      "sh ~other/rel.sh && sh work~/rel.sh && sh $HOMES/rel.sh",
    );
  });

  it("recognizes ~<own-user> in goes-on startup-file checks and home prefixes", () => {
    expect(goesOnInText(`echo x >> ~${ownUser}/.zshrc`, home)).toContain("~/.zshrc");
    expect(goesOnInText(`cd ~${ownUser} && echo x >> .bashrc`, home)).toContain("~/.bashrc");
    expect(homePathPrefixes()).toContain(`~${ownUser}/`);
    expect(HOME_TOKEN_PREFIX.test("~other/file")).toBe(true);
    expect(HOME_TOKEN_PREFIX.test("~1.2.3")).toBe(false);
  });

  it("flags ~other/file as outside workspace and resolves foldersOfLine with home signs", () => {
    const req = {
      id: "1",
      callId: "1",
      toolName: "shell",
      arguments: { command: "cat ~otheruser/.bashrc" },
      reason: "test",
    } as unknown as ToolApprovalRequest;
    expect(outsideWorkspacePathForWorkspace(req, home)).toBe("~otheruser/.bashrc");
    expect(foldersOfLine("cd ~/work/shop && ls", home)).toContain(path.join(home, "work", "shop"));
    expect(foldersOfLine('cd "$HOME/work/shop" && ls', home)).toContain(
      path.join(home, "work", "shop"),
    );
  });

  it("preserves slash forms and never shortens foreign sibling home paths", () => {
    expect(expandHomeSlashed("$HOME/vault/**")).toBe(`${home.replaceAll("\\", "/")}/vault/**`);
    expect(shownPlace(`${home}2/secret.txt`)).toBe(`${home}2/secret.txt`);
  });

  it("homeSignAt only expands ~<own-user> when passwd home matches HOME", () => {
    const signs = certainHomeSigns();
    expect(signs.home).toBe(home);
    expect(homeSignAt(signs, "cat ~/work/a", 4, false)).toEqual({ text: home, length: 1 });
    expect(homeSignAt(signs, 'cat "$HOME/work/a"', 5, true)).toEqual({ text: home, length: 5 });
    expect(homeSignAt(signs, 'cat "~/work/a"', 5, true)).toBeUndefined();
    expect(
      homeSignAt({ home: "/home/alice", ownUser: "alice" }, "cat ~alice/a", 4, false),
    ).toEqual({ text: "/home/alice", length: 6 });
    expect(
      homeSignAt({ home: "/home/alice", ownUser: "alice" }, "cat ~bob/a", 4, false),
    ).toBeUndefined();
  });
});
