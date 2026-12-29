/** What `omega skill list` says about the skills that are not in its list. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectSkillInventory, renderSkillInventory } from "./skill-inventory.js";
import { skillCommand } from "./skill-command.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function computer(files: Readonly<Record<string, string>>) {
  const root = mkdtempSync(path.join(tmpdir(), "omega-skill-notes-"));
  folders.push(root);
  const cwd = path.join(root, "project");
  mkdirSync(cwd);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  const list = async (...args: string[]): Promise<{ code: number; out: string; notes: string }> => {
    let out = "";
    let notes = "";
    const code = await skillCommand(["list", ...args], {
      cwd,
      env: { HOME: path.join(root, "home"), OMEGA_HOME: path.join(root, "home", ".omega") },
      stdout: {
        write: (text: string) => {
          out += text;
          return true;
        },
      },
      stderr: {
        write: (text: string) => {
          notes += text;
          return true;
        },
      },
    });
    return { code, out, notes };
  };
  return { cwd, list };
}

const skill = (name: string): string =>
  `---\nname: ${name}\ndescription: About ${name}.\n---\nDo it well.\n`;

describe("omega skill list and the skills of a chat", () => {
  it("names on stderr the person's own skills and the ones that do not load, and keeps the list as it is", async () => {
    const { cwd, list } = computer({
      "project/.omega/skills/deploy/SKILL.md": skill("deploy"),
      "project/.omega/skills/broken/SKILL.md": "---\nname: broken\n---\nNo description.\n",
      "home/.omega/skills/house-style/SKILL.md": skill("house-style"),
    });
    const inventory = await collectSkillInventory({ cwd });
    expect(inventory.skills.map((entry) => entry.name)).toEqual(["deploy"]);
    const shown = await list();
    expect(shown).toMatchObject({ code: 0, out: `${renderSkillInventory(inventory)}\n` });
    const lines = shown.notes.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      "omega skill list: a chat here also uses house-style, from ~/.omega/skills/house-style/SKILL.md",
    );
    expect(lines[1]).toMatch(
      /^omega skill list: a chat here does not use \.omega\/skills\/broken\/SKILL\.md: description /u,
    );
    const json = await list("--json");
    expect(JSON.parse(json.out)).toEqual({ count: 1, ...inventory });
    expect(json.notes).toBe(shown.notes);
  });

  it("says nothing more when the list has every skill", async () => {
    const { list } = computer({ "project/.omega/skills/deploy/SKILL.md": skill("deploy") });
    expect((await list()).notes).toBe("");
  });
});
