/** What goes on after Omega is closed asks each time, in a trusted folder and inside a script too, and says so on its card. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { farAct, mayActFar } from "./far-acts.js";
import { farActOfScripts } from "./far-scripts.js";
import { EVERY_TERMINAL, GOES_ON } from "./goes-on.js";
import type { ChatConfirmRequest } from "./types.js";

vi.mock(
  "./shell-confinement-posture.js",
  async () => await vi.importActual("./shell-confinement-posture.js"),
);

let home = "";
let shop = "";
const put = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
  writeFileSync(path.join(home, file), text);
};
beforeAll(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-goes-on-")));
  shop = path.join(home, "shop");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  put(".zshrc", "one\n");
  put(".config/app/settings.json", "{}\n");
  put("shop/cron.txt", "0 3 * * * true\n");
  put("shop/addcron.sh", "#!/bin/sh\ncrontab cron.txt\n");
  put("shop/tidy.sh", "echo tidy\n(crontab -l 2>/dev/null; echo '0 3 * * * true') | crontab -\n");
  put("shop/shell.sh", "echo 'export A=1' >> ~/.bashrc\n");
  put("shop/named.sh", 'RC="$HOME/.zshrc"\necho "export A=1" >> "$RC"\n');
  put("shop/agent.sh", "mkdir -p ~/Library/LaunchAgents\ncp x.plist ~/Library/LaunchAgents/\n");
  put("shop/says.sh", 'echo "Add this to ~/.zshrc: eval x >> ~/.zshrc"\n# echo x >> ~/.zshrc\n');
  put(
    "shop/reads.sh",
    ". ~/.bashrc\ngrep PATH ~/.zshrc > here.txt\ncat ~/.profile | tee copy.txt\n",
  );
  put("shop/turn.sh", 'for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do\n  echo x >> "$rc"\ndone\n');
  put("shop/inner.sh", 'bash -c "echo x >> ~/.bashrc"\n');
  put("shop/here.sh", "cat >> ~/.zshrc <<EOF\nexport A=1\nEOF\n");
  put("shop/fed.sh", "bash <<'EOF'\necho x >> ~/.profile\nEOF\n");
  put(
    "shop/usage.sh",
    "usage() {\n  cat <<EOF\nAdd this: echo x >> ~/.zshrc\necho x >> ~/.zshrc\ncrontab cron.txt\nEOF\n}\nusage\n",
  );
  put(
    "shop/page.sh",
    "cat > INSTALL.md <<-'END'\n\tcp a.plist ~/Library/LaunchAgents/\n\tEND\necho made\n",
  );
  put("shop/image.sh", "docker build - <<EOF\nFROM a\nRUN echo x >> /root/.bashrc\nEOF\n");
  put("shop/container.sh", "docker run --rm img bash -c 'echo x >> ~/.bashrc'\n");
  put("shop/pod.sh", 'cd . && kubectl exec -it web -- sh -c "echo x >> ~/.profile"\n');
  put("shop/host.sh", "ssh me@host bash -c 'echo x >> ~/.bashrc'\n");
  put("shop/both.sh", "docker run --rm img true && bash -c 'echo x >> ~/.bashrc'\n");
  put("shop/shift.sh", "echo $((1 << 2))\ngrep x ~/.zshrc\n");
  put("shop/a.txt", "one\n");
  put("notes.txt", "one\n");
  put(
    "shop/package.json",
    JSON.stringify({ scripts: { setup: "crontab cron.txt", test: "sh addcron.sh", build: "tsc" } }),
  );
  symlinkSync(path.join(home, ".zshrc"), path.join(shop, "link"));
  put("dotfiles/zprofile", "one\n");
  put("dotfiles/fish/config.fish", "one\n");
  put("dotfiles/readme.md", "one\n");
  symlinkSync(path.join(home, "dotfiles/zprofile"), path.join(home, ".zprofile"));
  symlinkSync(path.join(home, "dotfiles/fish"), path.join(home, ".config/fish"));
  put("dotfiles/xprofile", "one\n");
  symlinkSync(path.join(home, "dotfiles/xprofile"), path.join(home, ".xprofile"));
  put("shop/plain.sh", "echo x >> .zshrc\n");
  put("shop/goes.sh", "cd ~\necho x >> .bashrc\n");
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const STAYS = [
  "echo '0 3 * * * true' | crontab -",
  "crontab cron.txt",
  "crontab < cron.txt",
  "crontab - <<'EOF'\n0 3 * * * true\nEOF",
  "(crontab -l 2>/dev/null; echo '0 3 * * * true') | crontab -",
  "crontab -e",
  "echo true | at now + 1 hour",
  "at -f job.sh midnight",
  "echo true | batch",
  "systemd-run --user --on-calendar=daily true",
  "systemd-run --user sleep 100",
  "systemctl --user enable --now tick.timer",
  "loginctl enable-linger",
  "launchctl load ~/x.plist",
  "launchctl load -w x.plist",
  "launchctl bootstrap gui/501 x.plist",
  "launchctl submit -l x -- true",
  "brew services start postgresql",
  "pm2 startup",
  "schtasks /create /tn x /tr a.exe /sc daily",
  "echo x >> ~/.bashrc",
  'echo x >> "$HOME/.zshrc"',
  "echo x | tee -a ~/.profile",
  "cp x.plist ~/Library/LaunchAgents/",
  "sed -i '' 's/a/b/' ~/.zprofile",
  "ln -s /x/y.desktop ~/.config/autostart/y.desktop",
  "/usr/bin/crontab cron.txt",
  "echo true | /usr/bin/at now + 1 hour",
  "cat >> ~/.zshrc <<EOF\nexport A=1\nEOF",
  'bash -c "echo x >> ~/.bashrc"',
  "echo x >> ~/.bash_aliases",
];
const ENDS = [
  "crontab -l",
  "crontab -l | grep backup",
  "crontab -l -u me",
  "atq",
  "at -l",
  "at -d 3",
  "systemd-run --user --scope npm test",
  "systemd-run --user --wait npm test",
  "systemctl status nginx",
  "systemctl --user list-timers",
  "launchctl list",
  "launchctl print gui/501",
  "brew services list",
  "brew install jq",
  "pm2 list",
  "pm2 start own.js",
  "brew services restart postgresql",
  "systemctl restart nginx",
  "schtasks /query",
  "cat ~/.zshrc",
  "source ~/.bashrc",
  "grep -n PATH ~/.zshrc > here.txt",
  "cp ~/.zshrc here.txt",
  "echo 'echo x >> ~/.zshrc'",
  "git commit -m 'at last: crontab'",
  "ls /etc/cron.d",
  "./batch",
  "./bin/at 5",
  "bin/batch --size 5",
  "sh ./crontab x",
  "docker exec web crontab cron.txt",
  "docker run --rm img bash -c 'echo x >> ~/.bashrc'",
  "git commit -F - <<'EOF'\nWrite the docs\n\necho x >> ~/.zshrc\nEOF",
  "cat > INSTALL.md <<'EOF'\necho x >> ~/.zshrc\nEOF",
  "npm run build",
  "look at this",
];

const says = (text: string | undefined): boolean =>
  text?.startsWith(GOES_ON) === true || text?.startsWith(EVERY_TERMINAL) === true;

describe("the list", () => {
  it.each(STAYS)("asks: %s", (line) => {
    expect(mayActFar(line)).toBe(true);
    expect(says(farAct(line)), farAct(line)).toBe(true);
  });
  it.each(ENDS)("does not: %s", (line) => {
    expect(says(farAct(line))).toBe(false);
  });
  it.each([
    ["sh addcron.sh", "(crontab)"],
    ["sh tidy.sh", "(crontab)"],
    ["npm run setup", "(crontab)"],
    ["npm test", "(crontab)"],
    ["sh agent.sh", "(~/Library/LaunchAgents)"],
  ])("reads the script: %s", (line, named) => {
    expect(farActOfScripts(line, shop)).toBe(`${GOES_ON} ${named}`);
  });
  it.each([
    ["sh shell.sh", "(~/.bashrc)"],
    ["sh named.sh", "(~/.zshrc)"],
    ["sh turn.sh", "(~/.bashrc)"],
    ["sh inner.sh", "(~/.bashrc)"],
    ["sh both.sh", "(~/.bashrc)"],
    ["sh goes.sh", "(~/.bashrc)"],
    ["sh here.sh", "(~/.zshrc)"],
    ["sh fed.sh", "(~/.profile)"],
  ])("a file of the shell has words of its own: %s", (line, named) => {
    expect(farActOfScripts(line, shop)).toBe(`${EVERY_TERMINAL} ${named}`);
  });
  it.each([
    "sh says.sh",
    "sh reads.sh",
    "npm run build",
    "sh usage.sh",
    "sh page.sh",
    "sh image.sh",
    "sh plain.sh",
    "echo x >> .zshrc",
    "sh container.sh",
    "sh pod.sh",
    "sh host.sh",
    "sh shift.sh",
  ])("a script that prints or reads such a file is none: %s", (line) =>
    expect(farActOfScripts(line, shop)).toBeUndefined(),
  );
});

it("in the home folder a plain name is that file", () => {
  for (const line of ["echo x >> .zshrc", "sh shop/plain.sh", "cp shop/a.txt ./.config/zsh/.zshrc"])
    expect(farActOfScripts(line, home), line).toContain(EVERY_TERMINAL);
  for (const line of ["cat .zshrc", "echo x >> notes.txt", "cp .zshrc shop/a.txt"])
    expect(farActOfScripts(line, home), line).toBeUndefined();
});

describe("the question", () => {
  const SHELLS = {
    "a Mac": { writeConfinement: "enforced", mechanism: "macos-seatbelt" },
    "nothing holds commands": { writeConfinement: "unenforced" },
    "Linux with namespaces": {
      writeConfinement: "enforced",
      mountNamespace: { enforced: true, readOnlyPaths: [], hiddenPaths: [], skipped: [] },
    },
  };
  const ask = async (
    toolName: string,
    args: Record<string, string>,
    more: { shell?: object; level?: string; root?: string; trusted?: boolean } = {},
  ): Promise<{ cards: ChatConfirmRequest[]; approved: boolean }> => {
    const cards: ChatConfirmRequest[] = [];
    const sandbox = new LocalSandbox({ mode: "local", root: more.root ?? shop, inheritEnv: false });
    Object.defineProperty(sandbox, "describeConfinement", {
      configurable: true,
      value: () => ({ shell: more.shell ?? SHELLS["a Mac"] }),
    });
    const trust = Object.assign(() => more.trusted !== false, {
      refused: () => false,
      heldBack: () => false,
    });
    const approve = makeChatApproveTool(
      {
        stdout: { write: () => true },
        confirm: async (card: ChatConfirmRequest) => {
          cards.push(card);
          return false;
        },
      } as never,
      true,
      sandbox,
      false,
      () => [],
      undefined,
      true,
      () => (more.level ?? "default") as never,
      () => [],
      trust as never,
    );
    const got = await approve(
      asBuiltInCall({
        id: "a",
        toolName: toolName as ToolApprovalRequest["toolName"],
        callId: "c",
        arguments: args,
        reason: "asks",
      }),
    );
    return { cards, approved: (got as { approved: boolean }).approved };
  };

  describe.each(Object.entries(SHELLS))("%s", (_name, shell) => {
    it.each(["default", "auto-edit"])("in a trusted folder at %s", async (level) => {
      for (const command of [
        "crontab cron.txt",
        "npm test",
        "sh named.sh",
        "launchctl load x.plist",
      ]) {
        const { cards, approved } = await ask("shell", { command }, { shell, level });
        expect(cards, command).toHaveLength(1);
        expect(says(cards[0]!.yes?.always), command).toBe(true);
        expect(cards[0]!.grants, command).toEqual([]);
        expect(approved).toBe(false);
      }
      for (const command of ["npm run build", "sh reads.sh"])
        expect((await ask("shell", { command }, { shell, level })).cards, command).toEqual([]);
    });
  });
  it("the card says it too where every command asks", async () => {
    const none = { enforced: false, readOnlyPaths: [], hiddenPaths: [], skipped: [] };
    const asksAll = { writeConfinement: "enforced", mountNamespace: none };
    for (const trusted of [true, false])
      for (const shell of [...Object.values(SHELLS), asksAll])
        for (const [command, named] of [
          ["crontab cron.txt", "crontab"],
          ["launchctl load x.plist", "launchctl load"],
          ["systemctl --user enable tick.timer", "systemctl enable"],
          ["npm run setup", "crontab"],
        ] as const) {
          const { cards } = await ask("shell", { command }, { trusted, shell });
          expect(cards[0]!.yes?.always, command).toBe(`${GOES_ON} (${named})`);
        }
  });
  it("full access runs it, as before", async () => {
    expect(await ask("shell", { command: "crontab cron.txt" }, { level: "full-access" })).toEqual({
      cards: [],
      approved: true,
    });
  });
  it("a file of this kind asks at edits without asking, by its name and through a link", async () => {
    for (const file of [
      ".zshrc",
      ".bash_aliases",
      ".config/zsh/.zshrc",
      ".oh-my-zsh/custom/x.zsh",
      ".zprofile",
      ".xprofile",
      ".config/fish/config.fish",
      "dotfiles/zprofile",
      "dotfiles/fish/config.fish",
      ".config/environment.d/x.conf",
      "Library/LaunchAgents/x.plist",
      ".config/autostart/x.desktop",
    ]) {
      const args = { path: file, content: "two\n" };
      const { cards } = await ask("file_write", args, { level: "auto-edit", root: home });
      expect(cards, file).toHaveLength(1);
      expect(says(cards[0]!.yes?.always), file).toBe(true);
    }
    for (const file of [
      "shop/a.txt",
      "notes.txt",
      ".config/app/settings.json",
      "dotfiles/readme.md",
    ]) {
      const args = { path: file, content: "two\n" };
      expect(await ask("file_write", args, { level: "auto-edit", root: home }), file).toMatchObject(
        {
          cards: [],
          approved: true,
        },
      );
    }
    for (const level of ["default", "auto-edit"])
      for (const to of [".bash_profile", ".config/fish/x.fish"]) {
        const args = { from: "notes.txt", to };
        const { cards } = await ask("file_move", args, { level, root: home });
        expect(cards, `${level} ${to}`).toHaveLength(1);
        expect(says(cards[0]!.yes?.always), `${level} ${to}`).toBe(true);
      }
    const linked = await ask(
      "file_write",
      { path: "link", content: "two\n" },
      { level: "auto-edit" },
    );
    expect(linked.cards).toHaveLength(1);
  });
});
