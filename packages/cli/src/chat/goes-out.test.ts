/** A script, target or word that says that something goes out is asked about each time, also in a trusted folder. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { wordThatGoesOut } from "./goes-out.js";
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
}
function chat({ trusted = true, isHeld = true, person = true, prefixes = [] }: Place = {}) {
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
    () => [],
    () => trusted,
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
  "npm run web:deploy",
  "npm --prefix shop run deploy",
  "npm -w web run release",
  "cd shop && npm run deploy",
  "cd shop && ./run.sh --deploy production",
  "CI=1 npm run deploy",
  "npm run ci",
  "npm run release",
  "npm run release:all",
  "npm run ship",
  "npm run publish:all",
  "npm run build-and-push",
  "npm run test-and-deploy",
  "npm run deploy:test",
  "npm run migrate:prod",
  "npm run db:push:prod",
  "npm run db -- --env production",
  "npm run db -- --env=prod",
  "STAGE=prod npm run migrate",
  "npm run deploy --dry-run",
  "yarn deploy",
  "yarn run release",
  "yarn workspace web deploy",
  "pnpm --filter web run deploy",
  "bun run ship",
  "make deploy",
  "make release",
  "make build push",
  "make -C shop release",
  "make apply ENV=prod",
  "./deploy.sh",
  "./run.sh --deploy production",
  "./shop/run.sh --deploy production",
  "bash shop/deploy.sh",
  "node scripts/deploy.mjs",
  "node -r dotenv/config scripts/deploy.js",
  "python3 scripts/release.py",
  "uv run scripts/release.py",
  "poetry run python scripts/release.py",
  "rake deploy",
] as const;
/** What people do every day: not one question more. */
const STAYS_HERE = [
  "npm test",
  "npm test -- deploy",
  "npm run test -- --grep release",
  "npm run e2e -- --grep upload",
  "npm run e2e:prod",
  "npm run test:deploy",
  "npm run release:test",
  "npm run release:check",
  "npm run release:verify",
  "npm run deploy:check",
  "npm run deploy:validate",
  "npm run deploy:dry-run",
  "npm run lint:release",
  "npm run release:lint",
  "npm run upload:mock",
  "npm run build",
  "npm run build:prod",
  "npm run build:release",
  "npm run release:build",
  "npm run start:prod",
  "npm run build -- --mode production",
  "NODE_ENV=production npm run build",
  "npm run db:migrate",
  "npm run db:push",
  "npm run db:rollback",
  "npm run migrate",
  "npm run deploy:status",
  "npm run deploy:local",
  "npm run release-notes",
  "npm run prepublishOnly",
  "npm run postdeploy",
  "npm run rollup",
  "npm run maps",
  "npm run deploy -- --dry-run",
  "npm ci --production",
  "yarn --production",
  "pnpm prune --prod",
  "npx nx test deploy-service",
  "npx turbo run build --filter=release",
  "cargo build --release",
  "make -n deploy",
  "make prod",
  "make all PROD=1",
  "make build ENV=prod",
  "make release/app",
  "node src/deploy.test.js",
  "node upload.test.js",
  "node test/upload.js",
  "python3 upload_test.py",
  "python3 tests/upload.py",
  "python3 -m pytest -k release",
  "node todo.js push milk",
  "python3 stack.py push 5",
  "python3 ship.py",
  "node src/upload.js",
  "node server.js production",
  "php -l deploy.php",
  "./build.sh production",
  "./build.sh --release",
  "./build.sh --push",
  "./run.sh production",
  "./run.sh --no-deploy",
  "./run.sh docs/deploy.md",
  "./deploy.sh --dry-run",
  "./deploy.sh --help",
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
      expect((await ask("./run.sh --deploy staging", "session", tool)).card).toBeDefined();
      expect(await ask("./run.sh --deploy staging", "no", tool)).toEqual({
        card: undefined,
        approved: true,
      });
      expect((await ask("./run.sh --deploy production", "no", tool)).card, tool).toBeDefined();
      expect((await ask("./run.sh --deploy", "no", tool)).card, tool).toBeDefined();
      expect((await chat()("./run.sh --deploy staging", "no", tool)).card, tool).toBeDefined();
    }
  });

  it("what was typed with /approve counts for the whole line only", async () => {
    const line = "npm run deploy";
    expect((await chat({ prefixes: ["npm run"] })(line, "no", "terminal_exec")).card).toBeDefined();
    expect((await chat({ prefixes: [line] })(line, "no", "terminal_exec")).card).toBeUndefined();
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
