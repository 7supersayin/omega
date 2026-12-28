// "confinement" is in the name so that the macOS job runs this file too: scripts/confinement-tests.mjs picks files by name.
import {
  chmodSync,
  chownSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FileDurableRunStore } from "@omega/core";
import { saveGatewayPlatform } from "@omega/gateway";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_SESSION_VERSION, OmegaAccountStore } from "../account/session-store.js";
import { saveProviderCredential } from "../auth/keyring.js";
import { RedactedSecret } from "../connect/redacted-secret.js";
import { OmegaConnectStore } from "../connect/store.js";
import { ensureGatewaySenderDir } from "../gateway/gateway-turn-policy.js";
import { saveGatewayAuth } from "../gateway-auth-store.js";
import { OmegaProviderStore } from "../providers/provider-store.js";
import { openSocietyBrain } from "../society/brain-store.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { getMcpSecret, setMcpSecret } from "./mcp-secrets.js";
import { loadMcpTokens, setMcpToken } from "./mcp-token-store.js";
import { mayClose } from "./omega-dir.js";
import { ChatSessionStoreV2 } from "./session-store-v2.js";

// Each case writes to the disk several times: about a second alone, and near five on a slow build server.
vi.setConfig({ testTimeout: 30_000 });

/** These tests may run in a container themselves. */
const place = vi.hoisted(() => ({ isContainer: false }));
vi.mock("./in-container.js", () => ({ isInContainer: () => place.isContainer }));

const VALUE = "example-value-for-this-test";
const time = new Date(0).toISOString();
const signIn = () => new RedactedSecret(VALUE, "example");

/** Everything that Omega saves in the folder of OMEGA_HOME and that used to close this folder to other users. */
const writers: Record<string, (home: string, env: NodeJS.ProcessEnv) => unknown> = {
  "a key": (_home, env) => new OmegaConnectStore({ env }).acknowledgeTos(time),
  "an account": (_home, env) => new OmegaProviderStore({ env }).removeAccount("nobody"),
  "a sign-in to an account": (_home, env) =>
    new OmegaAccountStore({ env }).save({
      version: ACCOUNT_SESSION_VERSION,
      serverUrl: "http://127.0.0.1:1",
      token: signIn(),
      accountId: "example",
      email: "person@example.com",
      loggedInAt: time,
    }),
  "a provider's key": (_home, env) =>
    saveProviderCredential({ provider: "openai", authMethod: "api_key", accessToken: VALUE }, env),
  "a sign-in to the gateway": (_home, env) =>
    saveGatewayAuth(
      {
        gatewayUrl: "http://127.0.0.1:1",
        authMode: "api_key",
        accessToken: VALUE,
        user: { id: "example", email: "person@example.com", name: "Person" },
        org: { id: "example", name: "Example", plan: "free" },
      },
      env,
    ),
  "an answer about a folder": (home, env) =>
    recordDirectoryTrustDecision({
      workspaceRoot: path.join(home, "project"),
      decision: "trusted",
      sessionId: "example",
      env,
    }),
  "a server's key": (_home, env) => setMcpSecret("EXAMPLE_KEY", VALUE, env),
  "a sign-in to a server": (_home, env) =>
    setMcpToken(
      {
        server: "example",
        accessToken: signIn(),
        tokenUrl: "http://127.0.0.1:1/token",
        clientId: "example",
        updatedAt: time,
        source: "login",
      },
      env,
    ),
  "a platform of the bot": (_home, env) => saveGatewayPlatform("slack", { botToken: VALUE }, env),
  "a sender of the bot": (home) =>
    ensureGatewaySenderDir(path.join(home, "gateway", "example", "person"), home),
  chats: (home) =>
    new ChatSessionStoreV2(path.join(home, "chat-sessions.json"), {
      notify: () => undefined,
    }).list(),
  "what the shared brain learned": (_home, env) =>
    openSocietyBrain([], { env }).contribute({
      goal: "example",
      artifact: "example",
      executionVerified: true,
      insight: "an example comes first",
      decomposition: ["one", "two"],
      provenance: { sessionId: "example", source: "assistant-remember-tool" },
    }),
  "run records": (home) =>
    new FileDurableRunStore(path.join(home, "runs.json")).create({
      agent: { id: "example", name: "Example", instructions: "", model: "example" },
      input: { input: "example" },
    }),
};

/** These look after a folder of their own in the home, or refuse an open `.omega` (the sign-in), and never closed the home. */
const LEAVES_HOME = new Set([
  "an answer about a folder",
  "a sender of the bot",
  "a sign-in to a server",
  "what the shared brain learned",
]);

const mode = (place: string): number => statSync(place).mode & 0o7777;

/** The rights of all that lies in a folder, as `path: mode`. */
function rightsIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true }).map((entry) => {
    const place = path.join(entry.parentPath, entry.name);
    return `${path.relative(folder, place)}: ${mode(place).toString(8)}`;
  });
}

describe.skipIf(process.platform === "win32")(
  "the rights of the folder that Omega saves in",
  () => {
    let root: string;
    let said: string[];

    beforeEach(() => {
      root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-shared-home-")));
      said = [];
      vi.spyOn(process.stderr, "write").mockImplementation((text) => {
        said.push(String(text));
        return true;
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      vi.resetModules();
      rmSync(root, { recursive: true, force: true });
    });

    function folder(name: string, rights: number): { home: string; env: NodeJS.ProcessEnv } {
      const home = path.join(root, name);
      mkdirSync(home);
      chmodSync(home, rights);
      return { home, env: { HOME: root, OMEGA_HOME: home } };
    }

    describe.each(Object.entries(writers))("when it saves %s", (name, save) => {
      it.each([0o755, 0o775, 0o2775, 0o1777])(
        "stay %o when the folder was there before, also the second time",
        async (rights) => {
          const { home, env } = folder("shared", rights);
          writeFileSync(path.join(home, "somebody-elses-file"), "");
          chmodSync(path.join(home, "somebody-elses-file"), 0o644);
          for (const round of ["first", "second"]) {
            await save(home, env);
            expect(mode(home), round).toBe(rights);
          }
          const open = rightsIn(home).filter((line) => !/: (?:2?700|600)$/.test(line));
          expect(open).toEqual(["somebody-elses-file: 644"]);
        },
      );

      if (!LEAVES_HOME.has(name)) {
        it("become private in a .omega that others can open", async () => {
          const { home, env } = folder(".omega", 0o755);
          await save(home, env);
          expect(mode(home)).toBe(0o700);
        });
      }

      it("are private from the start in a folder that Omega makes", async () => {
        const home = path.join(root, "new", "home");
        await save(home, { HOME: root, OMEGA_HOME: home });
        expect(mode(home)).toBe(0o700);
      });

      it.each([
        [".omega", "shared"],
        ["home", ".omega"],
      ])("stay as they are behind a link named %s that leads to %s", async (name, to) => {
        const { home } = folder(to, 0o755);
        const link = path.join(root, name);
        symlinkSync(home, link);
        try {
          await save(link, { HOME: root, OMEGA_HOME: link });
        } catch {
          // The stores for servers refuse a home behind a link, as before.
        }
        expect(mode(home)).toBe(0o755);
      });
    });

    it("let the keys for servers be read again from a folder that stays open", () => {
      const { env } = folder("shared", 0o755);
      setMcpSecret("EXAMPLE_KEY", VALUE, env);
      writers["a sign-in to a server"]!(root, env);
      expect(getMcpSecret("EXAMPLE_KEY", env)).toBe(VALUE);
      expect(loadMcpTokens(env).get("example")?.accessToken.reveal()).toBe(VALUE);
    });

    it("stay as they are for a folder named gateway that was in the home before", () => {
      const { home } = folder("shared", 0o755);
      const gateway = path.join(home, "gateway");
      mkdirSync(gateway);
      chmodSync(gateway, 0o755);
      ensureGatewaySenderDir(path.join(gateway, "example", "person"), home);
      expect(rightsIn(home)).toEqual(
        expect.arrayContaining([
          "gateway: 755",
          "gateway/example: 700",
          "gateway/example/person: 700",
        ]),
      );
    });

    it.runIf(process.getuid?.() === 0)(
      "stay as they are for root when a .omega belongs to somebody else",
      () => {
        const { home } = folder(".omega", 0o755);
        expect(mayClose(home)).toBe(true);
        chownSync(home, 1001, 1001);
        expect(mayClose(home)).toBe(false);
      },
    );

    describe("and what it says about them", () => {
      /** The module anew: it speaks once for each run of Omega. */
      const fresh = () => import("./omega-dir.js");

      it.each([
        [0o755, "can read Omega's home folder"],
        [0o777, "can read and change Omega's home folder"],
      ])("names a home that stays %o, and the way out, once", async (rights, words) => {
        const { home } = folder("shared", rights);
        vi.stubEnv("OMEGA_HOME", home);
        vi.resetModules();
        const { ensurePrivateOmegaDir } = await fresh();
        ensurePrivateOmegaDir(home);
        ensurePrivateOmegaDir(home);
        expect(said).toHaveLength(1);
        expect(said[0]).toContain(`Other users of this computer ${words} ${home}.`);
        expect(said[0]).toContain(`\`chmod 700 ${home}\``);
        expect(said[0]).toContain("OMEGA_HOME");
        expect(said[0]!.indexOf("\n")).toBe(said[0]!.length - 1);
      });

      it.each([
        ["a folder", (home: string) => `"${home}"`],
        ["two\nlines", () => '"$OMEGA_HOME"'],
      ])("names a home called %j so that a shell reads it as it is", async (name, shown) => {
        const { home } = folder(name, 0o755);
        vi.stubEnv("OMEGA_HOME", home);
        vi.resetModules();
        (await fresh()).ensurePrivateOmegaDir(home);
        expect(said).toHaveLength(1);
        expect(said[0]).toContain(`\`chmod 700 ${shown(home)}\``);
        expect(said[0]!.indexOf("\n")).toBe(said[0]!.length - 1);
      });

      it("says nothing in a container, where no other users are", async () => {
        const { home } = folder("shared", 0o777);
        vi.stubEnv("OMEGA_HOME", home);
        vi.resetModules();
        place.isContainer = true;
        try {
          (await fresh()).ensurePrivateOmegaDir(home);
        } finally {
          place.isContainer = false;
        }
        expect(said).toEqual([]);
        expect(mode(home)).toBe(0o777);
      });

      it("waits until Omega ends while the full-screen chat has the terminal", async () => {
        const { home } = folder("shared", 0o755);
        vi.stubEnv("OMEGA_HOME", home);
        vi.resetModules();
        vi.doMock("node:tty", async (original) => ({
          ...(await original<typeof import("node:tty")>()),
          isatty: () => true,
        }));
        const before = Object.getOwnPropertyDescriptor(process.stdin, "isRaw");
        const atEnd: (() => void)[] = [];
        vi.spyOn(process, "once").mockImplementation(((event: string, listener: () => void) => {
          if (event === "exit") atEnd.push(listener);
          return process;
        }) as typeof process.once);
        try {
          Object.defineProperty(process.stdin, "isRaw", { value: true, configurable: true });
          (await fresh()).ensurePrivateOmegaDir(home);
        } finally {
          if (before === undefined) Reflect.deleteProperty(process.stdin, "isRaw");
          else Object.defineProperty(process.stdin, "isRaw", before);
          vi.doUnmock("node:tty");
        }
        expect(said).toEqual([]);
        expect(atEnd).toHaveLength(1);
        atEnd[0]!();
        expect(said).toHaveLength(1);
      });

      it("is nothing for a private home, for Omega's own and for a folder that is not the home", async () => {
        const own = folder(".omega", 0o755).home;
        const closed = folder("closed", 0o700).home;
        const other = folder("other", 0o755).home;
        vi.resetModules();
        const { ensurePrivateOmegaDir } = await fresh();
        for (const home of [own, closed]) {
          vi.stubEnv("OMEGA_HOME", home);
          ensurePrivateOmegaDir(home);
          ensurePrivateOmegaDir(other);
        }
        expect(said).toEqual([]);
      });
    });

    describe("and at the start of Omega", () => {
      /** One run of Omega; what it returns looks at the first start again, as Omega does when it saves and when it ends. */
      async function start(home: string): Promise<() => void> {
        vi.stubEnv("HOME", root);
        vi.stubEnv("OMEGA_HOME", home);
        vi.spyOn(process, "once").mockReturnValue(process);
        vi.resetModules();
        const { noteFirstStart } = await import("../first-start.js");
        noteFirstStart(process.env);
        return () => noteFirstStart(process.env);
      }

      it.each([
        [0o777, 1],
        [0o755, 0],
      ])(
        "a home that is %o is named %i times, although nothing is saved",
        async (rights, times) => {
          await start(folder("shared", rights).home);
          expect(said).toHaveLength(times);
        },
      );

      it("a home that is no folder, as /dev/null, is not named", async () => {
        await start("/dev/null");
        (await import("./omega-dir.js")).noteOpenHome("/dev/null");
        expect(said).toEqual([]);
      });

      it("a home that a writer makes in this run without naming its rights becomes private", async () => {
        const home = path.join(root, "new");
        const again = await start(home);
        mkdirSync(home);
        chmodSync(home, 0o777);
        again();
        expect(mode(home)).toBe(0o700);
        expect(said).toEqual([]);
      });
    });
  },
);
