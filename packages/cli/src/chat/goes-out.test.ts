/** A script of the project whose name says that something goes out is asked about each time, also in a trusted folder. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { wordThatGoesOut } from "./goes-out.js";
import { askingAsLane, type LaneApprovalScope } from "./lane-approval-origin.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

// The setup of the suite pins a computer that does not hold commands; here the report of the sandbox counts.
vi.mock(
  "./shell-confinement-posture.js",
  async () => await vi.importActual("./shell-confinement-posture.js"),
);

let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-goes-out-")));
  for (const dir of [root, path.join(root, "shop")]) {
    mkdirSync(path.join(dir, "scripts"), { recursive: true });
    for (const name of ["work.js", "deploy.js", "deploy.mjs"])
      writeFileSync(path.join(dir, "scripts", name), "console.log('work');\n");
    writeFileSync(path.join(dir, "scripts/release.py"), "print('work')\n");
    writeFileSync(
      path.join(dir, "scripts/careful.mjs"),
      "const dryRun = process.argv.includes('--dry-run');\n",
    );
    writeFileSync(
      path.join(dir, "publish.sh"),
      '#!/bin/sh\n[ "$1" = --dry-run ] && exit\n[ "$1" = --help ] && exit\necho work\n',
      { mode: 0o755 },
    );
    for (const name of ["run.sh", "deploy.sh", "build.sh"])
      writeFileSync(path.join(dir, name), "#!/bin/sh\necho work\n", { mode: 0o755 });
    writeFileSync(
      path.join(dir, "Makefile"),
      ["build", "deploy", "release", "apply", "push"]
        .map((name) => `${name}:\n\techo work\n`)
        .join("\n"),
    );
    const names =
      "deploy deploy:prod deploy:status release release-notes migrate db:migrate migrate:prod build build:prod build-and-push start:prod db ship";
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "shop",
        scripts: {
          ...Object.fromEntries(names.split(" ").map((name) => [name, "node scripts/work.js"])),
          test: "node --test",
          "publish:careful": "node scripts/careful.mjs",
          ci: "npm run build && npm run deploy",
          maps: "npm run build && node scripts/upload-maps.js",
        },
      }),
    );
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Place {
  readonly trusted?: boolean;
  readonly isHeld?: boolean;
  readonly person?: boolean;
  readonly prefixes?: readonly string[];
  /** What was saved with "always". */
  readonly saved?: readonly string[];
  /** Trust comes later. */
  readonly trust?: { now: boolean };
}
function chat({
  trusted = true,
  isHeld = true,
  person = true,
  prefixes = [],
  saved = [],
  trust,
}: Place = {}) {
  const cards: ChatConfirmRequest[] = [];
  let answer: "no" | "once" | "session" = "no";
  const sandbox = new LocalSandbox({ mode: "local", root, inheritEnv: false });
  Object.defineProperty(sandbox, "describeConfinement", {
    configurable: true,
    writable: true,
    value: () => ({
      shell: {
        writeConfinement: "enforced",
        mountNamespace: { enforced: isHeld, readOnlyPaths: [], hiddenPaths: [], skipped: [] },
      },
    }),
  });
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: new SessionToolApprovals(),
      ...(person
        ? {
            confirm: async (card: ChatConfirmRequest) => {
              cards.push(card);
              if (answer === "session") void card.onApprovalScope?.("session");
              return answer !== "no";
            },
          }
        : {}),
    },
    person,
    sandbox,
    false,
    () => [...prefixes],
    undefined,
    true,
    () => "auto-edit",
    () => saved.map((pattern) => ({ pattern })) as never,
    () => trust?.now ?? trusted,
  );
  let calls = 0;
  /** `asks` or `runs`, and the card. */
  return async (line: string, next: typeof answer = "no", tool = "shell") => {
    answer = next;
    calls += 1;
    const before = cards.length;
    const [command = "", ...args] = line.split(" ");
    const said = await approve(
      asBuiltInCall({
        id: "a",
        toolName: tool as ToolApprovalRequest["toolName"],
        callId: `c${calls}`,
        arguments: tool === "shell" ? { command: line } : { command, args },
        reason: "asks",
      }),
    );
    return { card: cards[before], approved: said.approved };
  };
}

const GOES_OUT = [
  "npm run deploy",
  "npm run deploy:prod",
  "npm run deploy:test",
  "npm run deploy:preview",
  "npm run deploy:docs",
  "npm run deploy-prod",
  "npm run deployServer",
  "npm run deploy -- --dry-run",
  "npm run deploy --dry-run",
  "npm run release",
  "npm run release:all",
  "npm run release:build-and-push",
  "npm run publish:all",
  "npm --prefix shop run deploy",
  "npm -w web run release",
  "cd shop && npm run deploy",
  "CI=1 npm run deploy",
  "npm test && npm run deploy",
  "yarn deploy",
  "yarn run release",
  "yarn workspace web deploy",
  "pnpm --filter web run deploy",
  "bun run release",
  "turbo run deploy",
  "nx run web:deploy:production",
  "make deploy",
  "make release",
  "make deploy ENV=prod",
  "cd shop && make release",
  "just deploy production",
  "rake deploy",
  "./deploy.sh",
  "./deploy.sh production",
  "./deploy.sh --dry-run",
  "./deploy.sh --help",
  "./shop/deploy.sh",
  "bash shop/deploy.sh",
  "node release.js",
  "node scripts/deploy.mjs",
  "node -r dotenv/config scripts/deploy.js",
  "python3 scripts/release.py",
  "uv run scripts/release.py",
  "poetry run python scripts/release.py",
] as const;
/** What people do every day: not one question more. */
const STAYS_HERE = [
  "npm test",
  "npm test -- deploy",
  "npm run test -- --grep release",
  "npm run test:deploy",
  "npm run check-release",
  "npm run lint:deploy",
  "npm run docs:deploy",
  "npm run ci:deploy",
  "npm run web:deploy",
  "npm run build-and-push",
  "npm run build:release",
  "npm run ci",
  "npm run ship",
  "npm run push",
  "npm run dev:upload",
  "npm run migrate:prod",
  "npm run db:push",
  "npm run build:prod",
  "npm run start:prod",
  "npm run seed -- --env production",
  "npm run deploy:check",
  "npm run deploy:status",
  "npm run deploy:dry-run",
  "npm run deploy:local",
  "npm run release:build",
  "node release-build.js",
  "npm run release:check",
  "npm run release-notes",
  "npm run redeployer",
  "npm run prepublishOnly",
  "npm run postdeploy",
  "npm run publish:careful -- --dry-run",
  "NODE_ENV=production npm run build",
  "npm ci --production",
  "npx nx test deploy-service",
  "npx turbo run build --filter=release",
  "cargo build --release",
  "cargo run --bin shop -- deploy",
  "make -n deploy",
  "make build release",
  "make -C build release",
  "make release/app",
  "make prod",
  "make apply ENV=prod",
  "node cli.js deploy",
  "node cli.js release",
  "node cli.js publish --help",
  "python3 -m app deploy",
  "python3 manage.py test deploy",
  "poetry run python manage.py test deploy",
  "python3 scripts/plot_release.py",
  "python3 parse_deployment.py",
  "node todo.js push milk",
  "node server.js production",
  "node src/deploy.test.js",
  "node test/deploy.js",
  "python3 deploy_test.py",
  "python3 -m pytest -k release",
  "php -l deploy.php",
  "./build.sh --release",
  "./run.sh --deploy production",
  "./run.sh docs/deploy.md",
  "./publish.sh --dry-run",
  "./publish.sh --help",
  "cd shop && ./publish.sh --dry-run",
  "grep -rn deploy src",
  "cat scripts/deploy.js",
  "git log --grep deploy",
  "echo deploy",
] as const;

describe("in a trusted folder, where commands are held", () => {
  it.each(GOES_OUT)("asks each time: %s", async (line) => {
    const ask = chat();
    for (const answer of ["once", "once"] as const) {
      const { card } = await ask(line, answer);
      expect(card?.factor).toBe("far_act");
      expect(card?.grants).toEqual(["session"]);
      expect(card?.yes?.because).toMatch(
        /^this (?:publishes something|can change things outside this computer) \(\w+\)$/u,
      );
      expect(card?.askedForLackOfTrust).toBeUndefined();
    }
  });

  it.each(STAYS_HERE)("runs or asks as before: %s", async (line) => {
    expect(wordThatGoesOut(line, root)).toBeUndefined();
    const { card } = await chat()(line);
    expect(card?.yes?.because ?? "").not.toMatch(/\((?:deploy|release|prod|production|push)\)$/u);
  });

  it("a yes for exactly this line holds for the chat, and for no other one", async () => {
    for (const tool of ["shell", "terminal_exec"]) {
      const ask = chat();
      expect((await ask("./deploy.sh staging", "session", tool)).card).toBeDefined();
      expect(await ask("./deploy.sh staging", "no", tool)).toEqual({
        card: undefined,
        approved: true,
      });
      expect((await ask("./deploy.sh production", "no", tool)).card, tool).toBeDefined();
      expect((await ask("./deploy.sh", "no", tool)).card, tool).toBeDefined();
      expect((await chat()("./deploy.sh staging", "no", tool)).card, tool).toBeDefined();
    }
  });

  it("a yes that was given before keeps counting", async () => {
    for (const tool of ["shell", "terminal_exec"]) {
      for (const place of [{ prefixes: ["npm run"] }, { prefixes: ["npm run deploy"] }]) {
        expect((await chat(place)("npm run deploy", "no", tool)).approved, tool).toBe(true);
        expect((await chat(place)("npm run deploy -- now", "no", tool)).approved, tool).toBe(true);
        // It is one for npm, and for no other program.
        expect((await chat(place)("make deploy", "no", tool)).card, tool).toBeDefined();
      }
      for (const prefixes of [["npm run build"], ["npm run dep"], ["make"]])
        expect((await chat({ prefixes })("npm run deploy", "no", tool)).card, tool).toBeDefined();
      const saved = ["npm run deploy"];
      expect((await chat({ saved })("npm run deploy", "no", tool)).approved, tool).toBe(true);
      expect((await chat({ saved })("npm run deploy -- now", "no", tool)).card).toBeDefined();
      expect((await chat({ saved })("npm run release", "no", tool)).card, tool).toBeDefined();
    }
    const both = chat({ prefixes: ["npm run"] });
    expect((await both("cd shop && npm run deploy")).approved).toBe(true);
    expect((await both("npm run deploy && ./deploy.sh")).card).toBeDefined();
  });

  it("a helper is not asked about the name either, and gets nothing else of that yes", async () => {
    const asHelper = async (place: Place, line: string, tool = "shell") => {
      const cards: ChatConfirmRequest[] = [];
      const confirm = async (card: ChatConfirmRequest) => {
        cards.push(card);
        return false;
      };
      const lane = {
        io: { stdout: { write: () => true }, confirm },
        isTty: true,
        confirm: () => confirm,
        answers: new SessionToolApprovals(),
        orchestration: { approved: false },
        grants: new WeakSet(),
      } as LaneApprovalScope;
      const { approved } = await askingAsLane(lane, () => chat(place)(line, "no", tool));
      return { approved, card: cards[0] };
    };
    for (const tool of ["shell", "terminal_exec"]) {
      for (const place of [{ prefixes: ["npm run"] }, { saved: ["npm run deploy"] }]) {
        expect((await asHelper(place, "npm run deploy", tool)).approved, tool).toBe(true);
        expect((await asHelper(place, "make deploy", tool)).card, tool).toBeDefined();
        // Without trust it is asked about every command, whatever the chat was allowed.
        const elsewhere = { ...place, trusted: false };
        expect((await asHelper(elsewhere, "npm run deploy", tool)).card, tool).toBeDefined();
      }
      expect((await asHelper({}, "npm run deploy", tool)).card, tool).toBeDefined();
      // Asked for another reason: the chat's yes holds for the chat alone.
      const prefixes = ["npm install"];
      expect((await asHelper({ prefixes }, "npm install left-pad", tool)).card, tool).toBeDefined();
    }
    const inChat = await chat({ prefixes: ["npm install"] })(
      "npm install left-pad",
      "no",
      "terminal_exec",
    );
    expect(inChat).toEqual({ card: undefined, approved: true });
  });

  it("a yes for another script, also from before the folder was trusted, counts for none of these", async () => {
    const trust = { now: false };
    const ask = chat({ trust });
    for (const line of ["npm run build", "make build", "./run.sh"])
      expect((await ask(line, "session")).card?.grants, line).toContain("session");
    trust.now = true;
    expect(await ask("npm run build")).toEqual({ card: undefined, approved: true });
    for (const line of ["npm run deploy", "make release", "make deploy", "./deploy.sh"])
      expect((await ask(line)).card, line).toBeDefined();
  });

  it("a name that every object has is no script", () => {
    for (const line of [
      "npm constructor",
      "yarn toString",
      "npm run __proto__",
      "make hasOwnProperty",
    ])
      expect(wordThatGoesOut(line, root), line).toBeUndefined();
  });

  it("a dry run counts only where it is sure which file gets the option", () => {
    writeFileSync(path.join(root, "release-all.sh"), "[ $1 = --dry-run ] && exit\n");
    writeFileSync(path.join(root, "shop/release-all.sh"), "echo work\n");
    expect(wordThatGoesOut("./release-all.sh --dry-run", root)).toBeUndefined();
    expect(wordThatGoesOut("yarn publish:careful --dry-run", root)).toBeUndefined();
    for (const line of [
      "cd shop && ./release-all.sh --dry-run",
      "npm run deploy -- --dry-run && npm run publish:careful",
      "npm run publish:careful --dry-run",
      "npm --prefix shop run publish:careful -- --dry-run",
      "npm run publish:careful --prefix=shop -- --dry-run",
      "yarn workspace web publish:careful --dry-run",
      "pnpm -r run publish:careful --dry-run",
    ])
      expect(wordThatGoesOut(line, root), line).toBeDefined();
  });

  it.skipIf(process.platform === "win32")(
    "what is no plain file is not read for its options",
    () => {
      symlinkSync("/dev/zero", path.join(root, "release.sh"));
      expect(wordThatGoesOut("./release.sh --help", root)).toBe("release");
    },
  );

  it("where nobody can be asked it runs as before", async () => {
    expect((await chat({ person: false })("npm run deploy")).approved).toBe(true);
  });
});

describe("elsewhere", () => {
  it("in a folder that is not trusted the card offers no more than it did", async () => {
    for (const line of ["npm run deploy", "./deploy.sh"]) {
      const { card } = await chat({ trusted: false })(line);
      expect(card?.grants, line).toEqual([]);
      expect(card?.yes?.always, line).toBe("this can change things outside this computer (deploy)");
      expect(card?.askedForLackOfTrust, line).toBeUndefined();
    }
  });

  it("where every command asks anyway, a script keeps the yes that it had", async () => {
    for (const place of [{ isHeld: false }, { trusted: false }]) {
      const ask = chat(place);
      const { card } = await ask("npm run ship", "session");
      expect(card?.grants).toContain("session");
      expect(card?.yes?.brief).toBe('"npm run ship"');
      expect((await ask("npm run ship")).card).toBeUndefined();
    }
  });
});
