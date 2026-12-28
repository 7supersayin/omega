// "confinement" is in the name so that the macOS job runs this file too: scripts/confinement-tests.mjs picks files by name.
import {
  chmodSync,
  chownSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOME_ENTRIES, NOT_ENTERED } from "./home-entries.js";

/** These tests may run in a container themselves. */
const place = vi.hoisted(() => ({ isContainer: false }));
vi.mock("./in-container.js", () => ({ isInContainer: () => place.isContainer }));

const REPOSITORY = fileURLToPath(new URL("../../../../", import.meta.url));

/** Omega only writes these, or takes them as a lock: what stands in them decides nothing. */
const ONLY_WRITTEN = new Set([
  "auto-update.lock",
  "auto-update.log",
  "auto-update.wait-",
  "drive-noted",
  "telemetry-flush.lock",
]);

describe("the list of what Omega reads in its home", () => {
  it("names every file and folder that the command line joins to its home", () => {
    const source = path.join(REPOSITORY, "packages/cli/src");
    const files = readdirSync(source, { recursive: true, encoding: "utf8" }).filter(
      (file) => file.endsWith(".ts") && !/\.test\.ts$|test-helper|\.fixture\.ts$/.test(file),
    );
    const texts = new Map(
      files.map((file) => [file, readFileSync(path.join(source, file), "utf8")]),
    );
    const constant = (name: string, own: string): string | undefined =>
      [own, ...texts.values()]
        .map((text) => new RegExp(`const ${name}(?:: string)? =\\s*"([^"]+)"`).exec(text)?.[1])
        .find((value) => value !== undefined);
    const home =
      /path\.(?:join|resolve)\(\s*(?:connectHomeDir|connectBaseHomeDir|omegaHomeDirectory|omegaHomeDir|omegaHome|omegaFolder|profileHome|gatewayHomeDir)\((?:[^()]|\([^()]*\))*\)\s*,\s*(?:"([^"]+)"|([A-Z][A-Z0-9_]+))/g;
    const found = new Map<string, string>();
    for (const [file, text] of texts) {
      for (const [, literal, name] of text.matchAll(home)) {
        const entry = literal ?? constant(name!, text) ?? name!;
        // The registry's name is core's.
        found.set(
          entry === "OMEGA_PLUGIN_REGISTRY_FILE" ? "plugins.json" : entry.split("/")[0]!,
          file,
        );
      }
    }
    expect(found.size).toBeGreaterThan(50);
    const missing = [...found].filter(
      ([name]) => !HOME_ENTRIES.includes(name) && !ONLY_WRITTEN.has(name),
    );
    expect(missing, "add these to HOME_ENTRIES in home-entries.ts").toEqual([]);
  });

  it("names what the installation page says that Omega keeps in its home", () => {
    const page = readFileSync(
      path.join(REPOSITORY, "docs/public-docs/get-started/installation.md"),
      "utf8",
    );
    const table = page.slice(page.indexOf("### What gets written where")).split("\n### ")[0]!;
    const names = [...table.matchAll(/`~\/\.omega\/([A-Za-z][\w-]*(?:\.[\w-]+)*)/g)].map(
      ([, name]) => name!,
    );
    expect(new Set(names).size).toBeGreaterThan(50);
    const missing = names.filter((name) => !HOME_ENTRIES.includes(name) && !ONLY_WRITTEN.has(name));
    expect(missing.filter((name) => !name.endsWith(".lock"))).toEqual([]);
  });

  it("enters every folder but those that it names", () => {
    expect([...NOT_ENTERED].filter((name) => !HOME_ENTRIES.includes(name))).toEqual([]);
  });

  it("is in order and names nothing twice", () => {
    expect(HOME_ENTRIES).toEqual([...new Set(HOME_ENTRIES)].sort());
  });
});

describe.skipIf(process.platform === "win32").each([
  ["on a quick disk", false],
  ["on a slow drive", true],
])("what others put into the Omega home, %s", (_drive, isSlow) => {
  const posix = process as unknown as { getuid(): number };
  const me = process.getuid?.() ?? 0;
  const stranger = me + 1;
  let root: string;
  let home: string;
  let said: string[];
  let isDiskChosen: boolean;
  let planter: number;
  let atOnce: { open: number; most: number };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-home-entries-")));
    home = path.join(root, "shared");
    mkdirSync(home);
    said = [];
    isDiskChosen = false;
    planter = stranger;
    place.isContainer = false;
    atOnce = { open: 0, most: 0 };
    vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
    vi.stubEnv("OMEGA_HOME", home);
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.doUnmock("node:fs");
    vi.resetModules();
    rmSync(root, { recursive: true, force: true });
  });

  /** A disk on which a file that Omega makes belongs to `owner`; `more` replaces further calls. */
  function disk(owner: number, more: Partial<typeof import("node:fs")> = {}): void {
    vi.doMock("node:fs", async (original) => {
      const real = await original<typeof import("node:fs")>();
      const fstatSync = (opened: number) => Object.assign(real.fstatSync(opened), { uid: owner });
      const ask = more.lstatSync ?? real.lstatSync;
      const lstatSync = (place: string, options: { readonly throwIfNoEntry: false }) => {
        if (isSlow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 0.5);
        return ask(place, options);
      };
      // The same answers for questions that are asked at once.
      const lstat = async (place: string) => {
        atOnce.open += 1;
        atOnce.most = Math.max(atOnce.most, atOnce.open);
        await real.promises.lstat(place).catch(() => undefined);
        atOnce.open -= 1;
        const info = ask(place, { throwIfNoEntry: false });
        if (info === undefined) throw new Error("no such file");
        return info;
      };
      const promises = { ...real.promises, lstat, ...more.promises };
      return { ...real, fstatSync, ...more, lstatSync, promises };
    });
  }

  /** Runs the check as this user, or as another one, to whom the files here are somebody else's. */
  async function check(env: NodeJS.ProcessEnv = {}, user = me): Promise<string | undefined> {
    if (!isDiskChosen) {
      vi.resetModules();
      disk(user);
    }
    const { checkHomeEntries } = await import("./home-entries.js");
    vi.spyOn(posix, "getuid").mockReturnValue(user);
    try {
      await checkHomeEntries({ HOME: root, OMEGA_HOME: home, ...env });
      return undefined;
    } catch (error) {
      return (error as Error).message;
    } finally {
      vi.mocked(posix.getuid).mockRestore();
    }
  }
  /** From now on these places and what lies in them belong to another user, and everything else to this one. */
  function plant(...names: readonly string[]): void {
    const places = names.map((name) => path.join(home, name));
    const isPlanted = (place: string) =>
      places.some((one) => place === one || place.startsWith(`${one}${path.sep}`));
    const lstat = (place: string, options: { readonly throwIfNoEntry: false }) => {
      const info = lstatSync(place, options);
      return info !== undefined && isPlanted(place) ? Object.assign(info, { uid: planter }) : info;
    };
    isDiskChosen = true;
    vi.resetModules();
    disk(me, { lstatSync: lstat as typeof lstatSync });
  }
  const put = (name: string, rights = 0o644): string => {
    const place = path.join(home, name);
    mkdirSync(path.dirname(place), { recursive: true });
    writeFileSync(place, "{}");
    chmodSync(place, rights);
    return place;
  };
  const rightsOf = (place: string): number => statSync(place).mode & 0o7777;
  const notRoot = me !== 0; // for root the other user's number is one, and root's own files count for everybody

  describe.runIf(notRoot)("and that belongs to another user", () => {
    it.each(["config.json", "AGENTS.md", "providers.json", "models.json", "directory-trust.key"])(
      "%s ends the start in a home that others can write in",
      async (name) => {
        put(name);
        for (const rights of [0o777, 0o1777, 0o757]) {
          chmodSync(home, rights);
          const refusal = await check({}, stranger);
          expect(refusal, rights.toString(8)).toContain(`${name} (owner: user ${me})`);
          expect(refusal).toContain(`\`cd ${home} && sudo chown -R "$(id -u)" ${name}\``);
          expect(refusal).toContain(`\`cd ${home} && sudo find ${name} -user ${me} -delete\``);
          expect(refusal).toContain("OMEGA_TRUST_HOME=1");
        }
      },
    );

    it("names the command that keeps the files first, and says what the other one deletes", async () => {
      put("config.json");
      chmodSync(home, 0o777);
      const refusal = (await check({}, stranger))!;
      const [keeps, warning, deletes] = [
        "make them yours: `cd",
        "this command deletes them, and with them the answers saved there: `cd",
        "-delete`",
      ].map((words) => refusal.indexOf(words)) as [number, number, number];
      expect(keeps).toBeGreaterThan(0);
      expect(warning).toBeGreaterThan(keeps);
      expect(deletes).toBeGreaterThan(warning);
    });

    it("a folder ends it as well, and all of them are named", async () => {
      for (const name of ["skills/example/SKILL.md", "workflows/example.md", "config.json"])
        put(name);
      chmodSync(home, 0o777);
      const refusal = await check({}, stranger);
      expect(refusal).toContain(`: config.json, skills, workflows (owner: user ${me})`);
      expect(refusal).toContain(`sudo find config.json skills workflows -user ${me} -delete\``);
    });

    it("is used with OMEGA_TRUST_HOME, for volumes with other numbers", async () => {
      put("config.json");
      chmodSync(home, 0o777);
      for (const value of ["1", "true", " Yes "]) {
        expect(await check({ OMEGA_TRUST_HOME: value }, stranger)).toBeUndefined();
      }
      for (const value of ["", "0", "no"]) {
        expect(await check({ OMEGA_TRUST_HOME: value }, stranger)).toContain("did not start");
      }
    });

    it("does not end it where only the folder's owner writes, as with a home that a container is given", async () => {
      put("config.json");
      for (const rights of [0o700, 0o755, 0o711]) {
        chmodSync(home, rights);
        expect(await check({}, stranger), rights.toString(8)).toBeUndefined();
      }
    });

    it("does not end it on a drive that gives every file the same other owner", async () => {
      put("config.json");
      chmodSync(home, 0o777);
      isDiskChosen = true;
      disk(me); // the stranger's new file belongs to the owner of all the others
      expect(await check({}, stranger)).toBeUndefined();
      expect(readdirSync(home)).toEqual(["config.json"]);
    });

    it("does not end it for what this user cannot read, or what Omega does not read", async () => {
      put("config.json", 0o000);
      put("notes.txt");
      chmodSync(home, 0o777);
      expect(await check({}, stranger)).toBeUndefined();
    });
  });

  describe("and that Omega can do without", () => {
    const line = (what: string, names: string) =>
      `Omega does not use ${what} in its home folder ${home}, because they belong to user ${stranger}. If they are yours, for example ` +
      `from another computer, \`cd ${home} && sudo chown -R ${me} ${names}\` makes them yours again.\n`;
    /** What the check left out of the use, asked in the same program. */
    const leftOut = async (...names: readonly string[]) => {
      const { isLeftOut } = await import("./omega-dir.js");
      return names.filter((name) => isLeftOut(path.join(home, name)));
    };
    const all = ["rules", "kept-levels.json", "config.json", "profiles/work/rules"];

    it.each([
      ["rules", "rules/rules.json", 0o644],
      ["rules/rules.json", "rules/rules.json", 0o644],
      ["rules", "rules/rules.json", 0o000], // as it lies there after a move: nobody else may read it
      ["kept-levels.json", "kept-levels.json", 0o600],
    ])(
      "starts without %s of another user, and says it in one line",
      async (planted, file, rights) => {
        put("config.json");
        put(file, rights);
        plant(planted);
        for (const homeRights of [0o700, 0o777]) {
          chmodSync(home, homeRights);
          said.length = 0;
          expect(await check()).toBeUndefined();
          const name = planted.split("/")[0]!;
          const what = name === "rules" ? "the saved rules" : "the kept permission levels";
          expect(said).toEqual([line(what, name)]);
          expect(await leftOut(...all)).toEqual([name]);
        }
      },
    );

    it("names both in one line, and never the name of a profile", async () => {
      for (const file of ["rules/rules.json", "kept-levels.json", "profiles/work/rules/rules.json"])
        put(file);
      plant("rules", "kept-levels.json", "profiles/work/rules");
      expect(await check()).toBeUndefined();
      expect(said).toEqual([
        line(
          "the kept permission levels and the saved rules",
          "kept-levels.json profiles/*/rules rules",
        ),
      ]);
      expect(await leftOut(...all)).toEqual(["rules", "kept-levels.json", "profiles/work/rules"]);
    });

    it("ends the start for the rest as before; one command makes all of it yours, and the other deletes none of these", async () => {
      for (const file of ["rules/rules.json", "kept-levels.json", "config.json"]) put(file);
      plant("rules", "kept-levels.json", "config.json");
      const refusal = await check();
      expect(refusal).toContain(`lie in: config.json (owner: user ${stranger})`);
      expect(refusal).toContain('sudo chown -R "$(id -u)" config.json kept-levels.json rules`');
      expect(refusal).toContain(`sudo find config.json -user ${stranger} -delete\``);
      expect(said).toEqual([]);
    });

    it("uses what is this user's or root's, what a container finds, and all of a home that is trusted", async () => {
      put("rules/rules.json");
      put("kept-levels.json");
      expect(await check()).toBeUndefined();
      plant("rules", "kept-levels.json");
      expect(await check({ OMEGA_TRUST_HOME: "1" })).toBeUndefined();
      place.isContainer = true;
      expect(await check()).toBeUndefined();
      place.isContainer = false;
      planter = 0;
      plant("rules", "kept-levels.json");
      expect(await check()).toBeUndefined();
      expect(said).toEqual([]);
      expect(await leftOut(...all)).toEqual([]);
    });
  });

  describe.runIf(notRoot)("and that is only numbered differently", () => {
    it("starts in a container, and says nothing about what it can read", async () => {
      place.isContainer = true;
      put("config.json");
      put("skills/example/SKILL.md");
      for (const rights of [0o777, 0o775, 0o700]) {
        chmodSync(home, rights);
        expect(await check({}, stranger), rights.toString(8)).toBeUndefined();
      }
      expect(said).toEqual([]);
    });

    it("starts in a container, and names in one line what it cannot read", async () => {
      place.isContainer = true;
      put("config.json", 0o000);
      put("skills/example/SKILL.md", 0o000);
      put("models.json");
      chmodSync(home, 0o777);
      expect(await check({}, stranger)).toBeUndefined();
      expect(said).toEqual([
        `Omega cannot read config.json, skills in its home folder ${home}, because they belong to user ${me} and Omega runs ` +
          `as user ${stranger}: \`cd ${home} && chown -R ${stranger} config.json skills\`, as root, changes that.\n`,
      ]);
    });

    it("starts with files that root left there, and names the command that gives them back", async () => {
      planter = 0;
      put("config.json", 0o000);
      put("models.json");
      put("workflows/example.md");
      for (const rights of [0o777, 0o700]) {
        chmodSync(home, rights);
        plant("config.json", "models.json", "workflows");
        said.length = 0;
        expect(await check(), rights.toString(8)).toBeUndefined();
        expect(said).toEqual([
          `Omega cannot read config.json in its home folder ${home}, because it belongs to root: ` +
            `\`cd ${home} && sudo chown -R ${me} config.json\` makes it yours.\n`,
        ]);
      }
    });

    it("starts in a container with a link of another number that leads nowhere", async () => {
      place.isContainer = true;
      symlinkSync(path.join(root, "nowhere"), path.join(home, "config.json"));
      chmodSync(home, 0o777);
      expect(await check({}, stranger)).toBeUndefined();
      expect(said).toEqual([]);
    });

    it("is looked at once for a start, also when two parts of the program ask", async () => {
      planter = 0;
      put("config.json", 0o000);
      put("models.json", 0o000);
      plant("config.json", "models.json");
      const { checkHomeBefore } = await import("./home-entries.js");
      await checkHomeBefore(["chat"]);
      await checkHomeBefore(["chat"]);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("cannot read config.json, models.json in its home");
      expect(said[0]).toContain("because they belong to root");
    });

    it("says only that it does not start when both are there", async () => {
      put("config.json", 0o000);
      put("models.json");
      isDiskChosen = true;
      vi.resetModules();
      const lstat = (at: string, options: { readonly throwIfNoEntry: false }) => {
        const info = lstatSync(at, options);
        const owner = { "config.json": 0, "models.json": stranger }[path.basename(at)];
        return info === undefined || owner === undefined
          ? info
          : Object.assign(info, { uid: owner });
      };
      disk(me, { lstatSync: lstat as typeof lstatSync });
      expect(await check()).toContain("lie in: models.json (");
      expect(said).toEqual([]);
    });
  });

  describe("and that belongs to another user, in a home of this one", () => {
    it.each([0o777, 0o755, 0o700])(
      "ends the start also when the home is %o now",
      async (rights) => {
        put("config.json");
        put("AGENTS.md");
        chmodSync(home, rights);
        plant("config.json");
        const refusal = await check();
        expect(refusal).toContain(`lie in: config.json (owner: user ${stranger})`);
        expect(refusal).toContain(`sudo find config.json -user ${stranger} -delete\``);
      },
    );

    it.each([
      ["skills", "skills/planted"],
      ["skills", "skills/own/SKILL.md"],
      ["skills", "skills/own/scripts/run.sh"],
      ["workflows", "workflows/planted.workflow.json"],
      ["profiles", "profiles/work"],
      ["profiles", "profiles/work/config.json"],
      ["profiles", "profiles/work/skills/own/SKILL.md"],
    ])("is found in %s: %s", async (entry, planted) => {
      put(planted.endsWith("planted") || planted.endsWith("work") ? `${planted}/x` : planted);
      put("skills/mine/SKILL.md");
      plant(planted);
      const refusal = await check();
      expect(refusal).toContain(`lie in: ${entry} (owner: user ${stranger})`);
      expect(refusal).not.toContain("planted");
    });

    it.each([
      ["leads nowhere", "nowhere"],
      ["leads to a file that nobody can read", "closed.json"],
    ])(
      "counts as a link that %s, because its maker can put a file there later",
      async (_what, to) => {
        writeFileSync(path.join(root, "closed.json"), "{}", { mode: 0o000 });
        symlinkSync(path.join(root, to), path.join(home, "config.json"));
        mkdirSync(path.join(home, "skills/own"), { recursive: true });
        symlinkSync(path.join(root, to), path.join(home, "skills/own/SKILL.md"));
        for (const planted of ["config.json", "skills/own/SKILL.md"]) {
          plant(planted);
          expect(await check(), planted).toContain(`lie in: ${planted.split("/")[0]!} (`);
        }
      },
    );

    it("is looked for no deeper than Omega's own files lie, and not in what is big and past", async () => {
      put("skills/own/node_modules/some/deep/file.js");
      put("backups/old/config.json");
      plant("skills/own/node_modules/some/deep", "backups/old");
      expect(await check()).toBeUndefined();
      plant("backups");
      expect(await check()).toContain("lie in: backups (");
    });

    it.skipIf(!notRoot)("counts in a folder that one may enter and not list", async () => {
      put("profiles/work/config.json");
      const profiles = path.join(home, "profiles");
      plant("profiles");
      try {
        chmodSync(profiles, 0o300);
        expect(await check()).toContain("lie in: profiles (");
        chmodSync(profiles, 0o200);
        expect(await check()).toBeUndefined();
      } finally {
        chmodSync(profiles, 0o755);
      }
    });

    it.each([
      [["chat"], true],
      [["mcp", "tools", "planted", "help"], true],
      [["theme", "help"], true],
      [["chat", "--json", "--help"], true],
      [["mcp", "add", "one", "program", "--", "--help"], true],
      [["chat", "--help"], false],
      [["mcp", "list", "-h"], false],
      [["help", "mcp"], false],
      [["--version"], false],
      [[], false],
    ] as const)("ends %j: %s", async (args, ends) => {
      put("config.json");
      plant("config.json");
      const { checkHomeBefore } = await import("./home-entries.js");
      const start = () => checkHomeBefore(args);
      if (ends) await expect(start()).rejects.toThrow("Omega did not start");
      else await expect(start()).resolves.toBeUndefined();
    });
  });

  it("is looked for in every file, however many there are, with at most 32 questions at once", async () => {
    for (let file = 0; file < 400; file += 1) put(`skills/own${file % 4}/file${file}.md`);
    if (!isSlow) vi.spyOn(performance, "now").mockReturnValue(1); // this machine may have a slow moment
    vi.stubEnv("UV_THREADPOOL_SIZE", undefined);
    for (const planted of ["file0.md", "file203.md", "file399.md"]) {
      plant(`skills/own${planted === "file0.md" ? 0 : 3}/${planted}`);
      expect(await check(), planted).toContain("lie in: skills (");
    }
    expect(atOnce.open).toBe(0);
    if (isSlow) expect(atOnce.most).toBe(32);
    else expect(atOnce.most).toBe(0);
    expect(process.env.UV_THREADPOOL_SIZE).toBeUndefined();
  });

  it("does not end the start in an open home that holds only this user's files", async () => {
    put("config.json");
    chmodSync(home, 0o777);
    expect(await check()).toBeUndefined();
    expect(said).toEqual([]);
  });

  it.runIf(me === 0)("counts root's files as everybody's own", async () => {
    put("config.json");
    chmodSync(home, 0o777);
    expect(await check({}, 1001)).toBeUndefined();
    chownSync(path.join(home, "config.json"), 1002, 1002);
    expect(await check({}, 1001)).toContain("(owner: user 1002)");
    expect(await check({}, 0)).toContain("(owner: user 1002)");
  });

  it("takes the right to write from others where an entry is this user's, and says nothing", async () => {
    const [file, inside, other] = [
      put("config.json", 0o666),
      put("skills/a/SKILL.md", 0o666),
      put("notes.txt", 0o666),
    ];
    const skills = path.join(home, "skills");
    chmodSync(skills, 0o1777);
    const elsewhere = path.join(root, "elsewhere.json");
    writeFileSync(elsewhere, "{}");
    chmodSync(elsewhere, 0o666);
    symlinkSync(elsewhere, path.join(home, "models.json"));
    chmodSync(home, 0o755);
    expect(await check()).toBeUndefined();
    expect([file, inside, skills].map(rightsOf)).toEqual([0o644, 0o644, 0o1755]);
    expect([other, elsewhere].map(rightsOf)).toEqual([0o666, 0o666]);
    expect(said).toEqual([]);
  });

  it("does not end the start where the home is a file or does not let this user through", async () => {
    put("config.json", 0o666);
    chmodSync(home, 0o677);
    expect(await check()).toBeUndefined();
    chmodSync(home, 0o755);
    const file = path.join(root, "file");
    writeFileSync(file, "");
    chmodSync(file, 0o777);
    for (const place of [file, "/dev/null"])
      expect(await check({ OMEGA_HOME: place }), place).toBeUndefined();
    expect(said).toEqual([]);
  });

  it("changes nothing in a home that nobody else gets into", async () => {
    const file = put("config.json", 0o666);
    chmodSync(home, 0o700);
    expect(await check()).toBeUndefined();
    expect(rightsOf(file)).toBe(0o666);
  });

  it.runIf(process.getgid?.() === me)(
    "leaves the rights of the user's own group alone",
    async () => {
      const file = put("config.json", 0o664);
      chmodSync(home, 0o777);
      expect(await check()).toBeUndefined();
      expect(rightsOf(file)).toBe(0o664);
    },
  );

  it("goes on with one line on stderr where the disk knows no rights", async () => {
    put("config.json", 0o666);
    put("AGENTS.md", 0o666);
    chmodSync(home, 0o777);
    isDiskChosen = true;
    disk(me, { fchmodSync: () => undefined });
    expect(await check()).toBeUndefined();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("can read and change Omega's home folder");
  });

  describe.each([
    ["one owner", { uid: me + 7 }],
    ["the same rights", { mode: 0o100777 }],
  ])("on a drive that gives every file %s", (_what, given) => {
    /** Three starts of Omega. */
    async function start(more: Partial<typeof import("node:fs")> = {}): Promise<void> {
      put("config.json", 0o666);
      chmodSync(home, 0o777);
      isDiskChosen = true;
      const fstat = (opened: number) => Object.assign(fstatSync(opened), given);
      for (let time = 0; time < 3; time += 1) {
        vi.resetModules();
        const fstatOfDrive = fstat as typeof fstatSync;
        disk(me, { fchmodSync: () => undefined, fstatSync: fstatOfDrive, ...more });
        expect(await check()).toBeUndefined();
      }
    }
    const line = () =>
      `Omega's home folder ${home} is on a drive that does not keep users apart, so other users of this computer can read and ` +
      "change what Omega saves there: to keep it private, set OMEGA_HOME to a folder on another drive.\n";

    it("says once for a home how to keep it private", async () => {
      await start();
      expect(said).toEqual([line()]);
      expect(readdirSync(home)).toEqual(["config.json", "drive-noted"]);
    });

    it("says it at each start where that cannot be remembered", async () => {
      const open = (...args: Parameters<typeof openSync>) => {
        if (String(args[0]).endsWith("drive-noted")) throw new Error("no space on the drive");
        return openSync(...args);
      };
      await start({ openSync: open });
      expect(said).toEqual([line(), line(), line()]);
    });
  });

  it.runIf(notRoot)(
    "is looked at before a command starts, and not for help",
    async () => {
      put("config.json");
      chmodSync(home, 0o777);
      vi.stubEnv("HOME", root);
      disk(stranger);
      const { tryRunFastCommand } = await import("../cli-fast-dispatch.js");
      const { main } = await import("../cli-main.js");
      vi.spyOn(posix, "getuid").mockReturnValue(stranger);
      await expect(tryRunFastCommand(["theme", "list"])).rejects.toThrow("Omega did not start");
      await expect(main(["profiles", "list"])).rejects.toThrow("Omega did not start");
      vi.spyOn(process.stdout, "write").mockReturnValue(true);
      await expect(main(["version"])).resolves.toBeUndefined();
    },
    60_000,
  );
});
