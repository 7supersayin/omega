import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { activeMentionToken, searchedPath } from "./input-completion.js";
import {
  chatProjectFiles,
  createProjectFiles,
  type FoundPaths,
  type ProjectFilesSource,
} from "./project-files.js";
import { matchPaths } from "./match-paths.js";
import { gitCheckIgnoredPaths } from "./tui/live-controller.js";
import { namesOfChat } from "./tui/files-of-chat.js";

const SHOP = [
  "README.md",
  "package.json",
  "src/cart.js",
  "src/prices.js",
  "src/shopping-cart/index.ts",
  "src/tui/live-controller.ts",
  "src/tui/ShoppingCart.tsx",
  "src/descartes.ts",
  "test/cart.test.js",
  "docs/carts/how.md",
  "डेटा/मूल्य.csv",
];
const files = (paths: readonly string[]) =>
  paths.map((one) => ({ path: one, kind: "file" as const }));
const found = (query: string, most = 60): string[] =>
  matchPaths(files(SHOP), query, most).map((one) => one.path);

/** A project in memory: folders are made of the paths. */
function source(
  paths: readonly string[],
  more: Partial<ProjectFilesSource> = {},
): ProjectFilesSource & { readonly looked: string[] } {
  const looked: string[] = [];
  return {
    looked,
    list: async (folder) => {
      looked.push(folder);
      const below = paths.flatMap((one) =>
        folder === "." ? [one] : one.startsWith(`${folder}/`) ? [one.slice(folder.length + 1)] : [],
      );
      return [...new Set(below.map((one) => one.split("/")[0]!))].map((name) => ({
        name,
        kind: below.includes(name) ? "file" : "directory",
      }));
    },
    named: async () => "none",
    leftOut: async () => [],
    lookAt: async (one) => ({ kind: paths.includes(one) ? "file" : "directory" }),
    ...more,
  };
}

/** git names these files. */
const byGit =
  (names: readonly string[], end: "all" | "part" = "all"): ProjectFilesSource["named"] =>
  async (take) => {
    take(names, true);
    return end;
  };
const isFile: ProjectFilesSource["lookAt"] = async () => ({ kind: "file" });

/** Asks until all is said, as the message box does. */
async function whole(
  find: (query: string) => Promise<FoundPaths>,
  query: string,
): Promise<FoundPaths> {
  for (;;) {
    const found = await find(query);
    if (found.complete) return found;
  }
}
const names = ({ entries }: Pick<FoundPaths, "entries">): string[] =>
  entries.map((one) => one.name);

describe("a file by the letters of its path", () => {
  it("the name itself first, then its beginning, a word in it, any place in it, and the folders", () => {
    expect(found("cart")).toEqual([
      "src/cart.js",
      "test/cart.test.js",
      "src/tui/ShoppingCart.tsx",
      "src/descartes.ts",
      "docs/carts/how.md",
      "src/shopping-cart/index.ts",
    ]);
    expect(found("CART.JS")).toEqual(["src/cart.js"]);
    expect(found("prices")).toEqual(["src/prices.js"]);
    expect(found("cart", 2)).toEqual(["src/cart.js", "test/cart.test.js"]);
  });

  it("a part of the path, and names in any script", () => {
    expect(found("tui/live")).toEqual(["src/tui/live-controller.ts"]);
    expect(found("मूल्य")).toEqual(["डेटा/मूल्य.csv"]);
  });

  it("a dash is the same as none, and a name with a dot or a folder counts as it is written", () => {
    const some = ["src/refund-mail-19.ts", "src/refund19.ts", "src/types/src/node.ts"];
    const all = (query: string) => matchPaths(files(some), query, 9).map((one) => one.path);
    expect(all("refund-19")).toEqual(["src/refund19.ts", "src/refund-mail-19.ts"]);
    expect(all("src-refund")).toEqual([]);
    expect(all("types/node")).toEqual([]);
    expect(all("refund.19")).toEqual([]);
  });

  it("the rows that are there keep the order they came in: the newest file of this chat first", () => {
    const rows = [
      { path: "out/sales.png", kind: "file", changedAt: 9 },
      { path: "out/sales.csv", kind: "file", changedAt: 7 },
      { path: "sales.md", kind: "file" },
      { path: "a/sales.md", kind: "file", isLast: true },
    ];
    expect(matchPaths([...rows].reverse(), "sales", 9)).toEqual(rows);
  });

  it("the beginnings of words, but no letters that are only scattered over a path", () => {
    expect(found("livecont")).toEqual(["src/tui/live-controller.ts"]);
    const config = [
      "live/controls.md",
      "test/a-live-container.ts",
      "test/live.config.ts",
      "packages/tui/live-controller.ts",
    ];
    expect(matchPaths(files(config), "livecont", 9).map((one) => one.path)).toEqual([
      "packages/tui/live-controller.ts",
      "test/live.config.ts",
      "test/a-live-container.ts",
      "live/controls.md",
    ]);
    expect(found("shcart")).toEqual(["src/tui/ShoppingCart.tsx", "src/shopping-cart/index.ts"]);
    expect(found("maria")).toEqual([]);
    expect(matchPaths(files(["memory/areas/run-in-all.ts"]), "maria", 9)).toEqual([]);
    expect(found("types/node")).toEqual([]);
    expect(found("ppr")).toEqual([]);
  });

  it("what leads out of the project is not searched for", () => {
    const asked = (text: string) => searchedPath(activeMentionToken(text));
    expect(asked("look at @cart")).toBe("cart");
    expect(asked("@cart.js:12-14")).toBe("cart.js");
    const outside = ["@../cart", "@./cart", "@..\\cart", "@/etc/pas", "@~/cart", "@C:/cart"];
    for (const text of ["@", "@src/", ...outside]) expect(asked(text)).toBeUndefined();
  });
});

describe("the names of a project", () => {
  it("come from git where there is one, with the folders they stand in, and no folder is read", async () => {
    const project = source([], {
      named: byGit(["src/cart/index.js", "src/cart/index.js", "cart.js"]),
      lookAt: async (one) =>
        one === "cart.js" ? undefined : { kind: one.endsWith(".js") ? "file" : "directory" },
    });
    const { entries, complete } = await createProjectFiles(project).find("cart");
    // cart.js is still in git's list but gone from the disk.
    expect(entries).toEqual([
      { name: "src/cart", kind: "directory" },
      { name: "src/cart/index.js", kind: "file" },
    ]);
    expect([complete, project.looked]).toEqual([true, []]);
  });

  it("a repository of its own inside the project is read: git names only its folder", async () => {
    const project = source(["vendor/shop/src/cart.js"], { named: byGit(["vendor/shop/", "a.js"]) });
    expect(names(await createProjectFiles(project).find("cart"))).toEqual([
      "vendor/shop/src/cart.js",
    ]);
    expect(project.looked).toEqual(["vendor/shop", "vendor/shop/src"]);
  });

  it("the folder of such a repository is looked at before it is read, and one that is no folder of the project is not", async () => {
    const project = source(["lib/cart.js", "far/cart.js"], {
      named: byGit(["lib/", "far/", "a.js"]),
      leftOut: async () => ["gone/"],
      lookAt: async (one) =>
        one === "far" || one === "gone"
          ? undefined
          : { kind: one.endsWith(".js") ? "file" : "directory" },
    });
    expect(names(await whole(createProjectFiles(project).find, "cart"))).toEqual(["lib/cart.js"]);
    expect(project.looked).toEqual(["lib"]);
  });

  it("packages that git leaves out are one row, also when their folder is called vendor", async () => {
    const paths = ["vendor/doctrine/MariaDBPlatform.php", "dist/vendor/maria.js"];
    const out = source(paths, {
      named: byGit(["routes/web.php"]),
      leftOut: async () => ["vendor/", "dist/"],
      lookAt: async (one) =>
        paths.some((all) => all.startsWith(`${one}/`)) ? { kind: "directory" } : undefined,
    });
    const files = createProjectFiles(out);
    expect(names(await whole(files.find, "maria"))).toEqual([]);
    expect(names(await whole(files.find, "vendor"))).toEqual(["vendor", "dist/vendor"]);
    // A project that keeps the folder has its own files in it.
    const kept = createProjectFiles(source(paths, { named: byGit(paths) }));
    expect(names(await whole(kept.find, "maria"))).toEqual([...paths].reverse());
  });

  it("are read folder by folder elsewhere, without the folders of git and packages", async () => {
    const project = source([
      "src/cart.js",
      "node_modules/cart/index.js",
      ".git/cart",
      ".github/cart.yml",
    ]);
    const files = createProjectFiles(project);
    const { entries, complete } = await files.find("cart");
    expect(entries.map((one) => one.name)).toEqual(["src/cart.js", ".github/cart.yml"]);
    expect(complete).toBe(true);
    expect(project.looked).toEqual([".", "src", ".github"]);
    // The folder itself can be taken, and stands behind all others.
    expect((await files.find("node_mod")).entries).toEqual([
      { name: "node_modules", kind: "directory", isLast: true },
    ]);
  });

  it("a folder that says it is a store of other people's files is one row", async () => {
    const project = source([
      "tools/py/pyvenv.cfg",
      "tools/py/lib/cart.py",
      "target/CACHEDIR.TAG",
      "target/debug/cart.d",
      "src/cart.rs",
    ]);
    const files = createProjectFiles(project);
    expect(names(await files.find("cart"))).toEqual(["src/cart.rs"]);
    expect(names(await files.find("target"))).toEqual(["target"]);
  });

  it("never offers what a message may not name, and follows no link", async () => {
    const project = source(["src/keys.js", "src/keys.env"], {
      lookAt: async (one) => ({ kind: one.endsWith(".env") ? "closed" : "file" }),
    });
    const list = project.list;
    const linked = {
      ...project,
      list: async (folder: string) => [
        ...(await list(folder)),
        ...(folder === "." ? [{ name: "keys-elsewhere", kind: "symlink" }] : []),
      ],
    };
    const { entries } = await createProjectFiles(linked).find("keys");
    expect(entries).toEqual([{ name: "src/keys.js", kind: "file" }]);
  });

  it("a path typed whole is offered although the project ignores it, and the answer says whether all was searched", async () => {
    const project = createProjectFiles(
      source(["dist/cart.js"], {
        named: byGit(["src/cart.js"]),
        lookAt: async (one) =>
          ["dist/cart.js", "src/cart.js"].includes(one) ? { kind: "file" } : undefined,
      }),
    );
    const ignored = { name: "dist/cart.js", kind: "file" };
    expect(await project.find("dist/cart.js")).toEqual({
      entries: [ignored],
      complete: true,
      all: true,
    });
    expect((await project.find("dist/ca")).entries).toEqual([]);
    const some = Array.from({ length: 500_001 }, (_, index) => ({
      name: `n${index}`,
      kind: "file",
    }));
    const large = createProjectFiles(
      source([], { list: async () => some, lookAt: async () => undefined }),
    );
    const found = await whole(large.find, "zebra");
    expect(found.all).toBe(false);
    expect(found.nothing?.[0]).toContain("not every folder could be read");
  });

  it("all that fit are in the list at once, and on a slow disk the first rows come soon", async () => {
    const some = Array.from({ length: 301 }, (_, index) => `src/cart${index + 100}.js`);
    for (const slow of [false, true]) {
      let looked = 0;
      const search = createProjectFiles(
        source([], {
          named: byGit(some),
          lookAt: async () => {
            looked += 1;
            if (slow) await new Promise((resolve) => setTimeout(resolve, 120));
            return { kind: "file" };
          },
        }),
      );
      const counts: number[] = [];
      for (let complete = false; !complete; ) {
        const found = await search.find("cart");
        counts.push(found.entries.length);
        complete = found.complete;
      }
      expect(counts).toEqual(slow ? [24, 124, 224, 301] : [301]);
      await search.find("cart1");
      expect(looked).toBe(301);
    }
  });

  it("says when more fit than the list holds", async () => {
    const some = Array.from({ length: 1_500 }, (_, index) => `src/cart${index}.js`);
    const search = createProjectFiles(source([], { named: byGit(some), lookAt: isFile }));
    const found = await whole(search.find, "cart");
    expect([found.entries.length, found.isCut]).toEqual([1_000, true]);
    expect((await whole(search.find, "cart14")).isCut).toBeUndefined();
  });

  it("a large project without git is read to its end, however long that takes, and once", async () => {
    let read = 0;
    const folders = 2_000;
    const list = async (folder: string) => {
      read += 1;
      await new Promise((resolve) => setImmediate(resolve));
      if (folder === ".")
        return Array.from({ length: folders }, (_, index) => ({
          name: `p${index}`,
          kind: "directory",
        }));
      return Array.from({ length: 100 }, (_, index) => ({
        name: folder === "p1999" && index === 99 ? "needle.ts" : `file-${index}.ts`,
        kind: "file",
      }));
    };
    const search = createProjectFiles(source([], { list, lookAt: isFile }));
    const found = await whole(search.find, "needle");
    expect(names(found)).toEqual(["p1999/needle.ts"]);
    expect(found.all).toBe(true);
    await search.find("file-7");
    expect(read).toBe(folders + 1);
  });

  it("a file that the chat has just made stands first at once, also when the names are read again meanwhile", async () => {
    let clock = 0;
    const real = performance.now.bind(performance);
    performance.now = () => real() + clock;
    try {
      const chat = {
        names: () => new Set(["out/sales.png"]),
        isEdited: () => false,
        since: () => 5,
      };
      const search = createProjectFiles(
        source([], {
          named: byGit(["docs/sales.md"]),
          leftOut: async () => ["out/sales.png"],
          lookAt: async (one) => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return { kind: "file", madeAt: 0, changedAt: one.startsWith("out/") ? 9 : 1 };
          },
        }),
        chat,
      );
      await whole(search.find, "zebra");
      clock = 60_000;
      expect(names(await search.find("sales"))).toEqual(["out/sales.png", "docs/sales.md"]);
      expect(names(await whole(search.find, "sales"))).toEqual(["out/sales.png", "docs/sales.md"]);
    } finally {
      performance.now = real;
    }
  });

  it("the rows keep their places when the names are read again, and what is new stands behind them", async () => {
    let now = ["src/cart-of-the-shop.js"];
    let clock = 0;
    const real = performance.now.bind(performance);
    performance.now = () => real() + clock;
    try {
      const search = createProjectFiles(
        source([], { named: (take) => byGit(now)(take), lookAt: isFile }),
      );
      await whole(search.find, "cart");
      now = ["cart.js", ...now];
      clock = 60_000;
      expect(names(await whole(search.find, "cart"))).toEqual([
        "src/cart-of-the-shop.js",
        "cart.js",
      ]);
      expect(names(await whole(search.find, "car"))).toEqual([
        "cart.js",
        "src/cart-of-the-shop.js",
      ]);
    } finally {
      performance.now = real;
    }
  });

  it("a slow project answers with what is known and says that there is more", async () => {
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const project = source(["cart.js", "deep/cart.ts"]);
    const list = project.list;
    const slow = {
      ...project,
      list: async (folder: string) => {
        if (folder !== ".") await gate;
        return list(folder);
      },
    };
    const search = createProjectFiles(slow);
    const first = await search.find("cart");
    expect(first).toEqual({
      entries: [{ name: "cart.js", kind: "file" }],
      complete: false,
      all: false,
      read: 2,
    });
    open();
    const second = await search.find("cart");
    expect(second.entries.map((one) => one.name)).toEqual(["cart.js", "deep/cart.ts"]);
    expect(second.complete).toBe(true);
  });

  it("a folder that does not answer holds nobody up, and the answer says that it was not read", async () => {
    const project = source(["src/cart.js", ...[1, 2, 3, 4, 5].map((n) => `net${n}/far/cart.js`)]);
    const list = project.list;
    const never = new Promise<never>(() => undefined);
    let open = 0;
    const asked: string[] = [];
    const search = createProjectFiles({
      ...project,
      lookAt: (one) => {
        if (one.startsWith("net")) asked.push(one);
        return project.lookAt(one);
      },
      list: (folder) => {
        if (!folder.startsWith("net")) return list(folder);
        open += 1;
        return never;
      },
    });
    const from = performance.now();
    expect(names(await search.find("cart"))).toEqual(["src/cart.js"]);
    expect(performance.now() - from).toBeLessThan(1_000);
    const found = await whole(search.find, "cart");
    expect([names(found), found.all]).toEqual([["src/cart.js"], false]);
    // The folder itself stays a row, and nobody asks it again for that.
    expect(names(await whole(search.find, "net"))).toEqual([
      "net1",
      "net2",
      "net3",
      "net4",
      "net5",
    ]);
    expect(asked).toEqual(["net4", "net5"]);
    // A program has four hands for its files: one stays free, now and at the next reading.
    expect(open).toBe(3);
  }, 15_000);

  it("a file in a folder that does not answer counts as not there, and is asked for once", async () => {
    let looks = 0;
    const chat = {
      names: () => new Set(["net/cart-a.png", "net/cart-b.png"]),
      isEdited: () => false,
      since: () => 5,
    };
    const search = createProjectFiles(
      source([], {
        named: byGit(["src/cart.js"]),
        lookAt: (one) => {
          if (!one.startsWith("net/")) return Promise.resolve({ kind: "file" });
          looks += 1;
          return new Promise(() => undefined);
        },
      }),
      chat,
    );
    expect(names(await whole(search.find, "cart"))).toEqual(["src/cart.js"]);
    const from = performance.now();
    for (const letters of ["car", "ca", "cart"])
      expect(names(await whole(search.find, letters))).toEqual(["src/cart.js"]);
    expect(performance.now() - from).toBeLessThan(1_000);
    expect(looks).toBe(2);
  }, 15_000);

  it("reads the folders once for many letters", async () => {
    const project = source(SHOP);
    const search = createProjectFiles(project);
    for (const letters of ["c", "ca", "car", "cart"]) await search.find(letters);
    expect(project.looked.filter((folder) => folder === ".")).toHaveLength(1);
  });

  it("a link that git names is not offered, and nobody looks where it leads", async () => {
    const at = mkdtempSync(path.join(tmpdir(), "omega-links-"));
    try {
      const inside = path.join(at, "shop");
      mkdirSync(path.join(inside, "src"), { recursive: true });
      mkdirSync(path.join(at, "outside"));
      writeFileSync(path.join(at, "outside", "link-secret.txt"), "far\n");
      writeFileSync(path.join(inside, "src", "links.js"), "near\n");
      symlinkSync(path.join(at, "outside"), path.join(inside, "linkdir"), "junction");
      for (const args of [
        ["init", "-q"],
        ["add", "-A"],
      ])
        execFileSync("git", args, { cwd: inside, stdio: "ignore" });
      const looked: string[] = [];
      const project = chatProjectFiles(inside, () => ({
        listEntries: async () => [],
        listFiles: async (one) => {
          looked.push(one);
          return readdirSync(path.join(inside, one));
        },
      }));
      expect((await project.findPaths("link")).entries).toEqual([
        { name: "src/links.js", kind: "file" },
      ]);
      // Also not when the whole path is typed, and not out of the folder.
      for (const typed of [
        "linkdir",
        "linkdir/link-secret.txt",
        "src/../../outside/link-secret.txt",
      ])
        expect((await project.findPaths(typed)).entries).toEqual([]);
      expect(looked).toEqual(["."]);
    } finally {
      rmSync(at, { recursive: true, force: true });
    }
  });

  it("does not look through a home folder, and says so", async () => {
    const at = mkdtempSync(path.join(tmpdir(), "omega-shop-"));
    mkdirSync(path.join(at, "src"));
    writeFileSync(path.join(at, "src", "prices.js"), "\n");
    const project = source(["src/prices.js"]);
    const looks = {
      listEntries: async (folder: string) =>
        (await project.list(folder)) as { name: string; kind: "file" | "directory" }[],
      listFiles: async (): Promise<readonly string[]> => {
        throw Object.assign(new Error("not a folder"), { code: "ENOTDIR" });
      },
    };
    for (const root of [homedir(), path.dirname(homedir())]) {
      const { entries, complete, nothing } = await chatProjectFiles(root, () => looks).findPaths(
        "cart",
      );
      expect([entries, complete]).toEqual([[], true]);
      expect(nothing?.[0]).toContain("not in your home folder");
    }
    expect(project.looked).toEqual([]);
    rmSync(at, { recursive: true, force: true });
  });

  it("no key waits for the search, however large the project is", async () => {
    const names = Array.from(
      { length: 200_000 },
      (_, i) => `packages/p${i % 90}/src/some-folder/Cart${i}Controller.test.ts`,
    );
    const search = createProjectFiles(source([], { named: byGit(names), lookAt: isFile }));
    await search.find("x");
    let longest = 0;
    let before = performance.now();
    const beat = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - before);
      before = now;
    }, 1);
    for (const letters of ["c", "cart1999", "cacont", "nothing"]) {
      for (let complete = false; !complete; ) ({ complete } = await search.find(letters));
    }
    clearInterval(beat);
    expect(longest).toBeLessThan(150);
    expect((await search.find("cart1999")).entries[0]?.name).toContain("/Cart1999Controller");
  });

  it("no key waits while one folder with 400,000 files is read", async () => {
    const pictures = Array.from({ length: 400_000 }, (_, i) => ({
      name: `img-${i}.jpg`,
      kind: "file",
    }));
    const search = createProjectFiles(
      source([], {
        named: byGit(["src/cart.js"]),
        leftOut: async () => ["data/"],
        list: async () => pictures,
        lookAt: async (one) =>
          one === "data" ? { kind: "directory" } : { kind: "file", changedAt: 9 },
      }),
      { names: () => new Set(["data"]), isEdited: () => false, since: () => 5 },
    );
    let longest = 0;
    let before = performance.now();
    const beat = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - before);
      before = now;
    }, 1);
    expect(names(await whole(search.find, "cart"))).toEqual(["src/cart.js"]);
    // Also when the chat names the folder: then each of them could be one that it has made.
    const found = await whole(search.find, "img-7");
    expect([found.entries.length, found.isCut]).toEqual([1_000, true]);
    clearInterval(beat);
    expect(longest).toBeLessThan(100);
  });

  it("finds the same among many names as among few, whatever stands around them", async () => {
    const some = [
      ...["src/cart.js", "a", "Straße/WARENKORB.ts", "İstanbul/cart-two.js", "z/live/controls.md"],
      ...["packages/tui/live-controller.ts", "c/a/r/t", "docs/Cart Of Tax.md", "q", "tart/carton"],
    ];
    const find = async (paths: readonly string[], query: string): Promise<string[]> =>
      names(
        await whole(
          createProjectFiles(
            source([], {
              named: byGit(paths),
              lookAt: async (one) => (paths.includes(one) ? { kind: "file" } : undefined),
            }),
          ).find,
          query,
        ),
      ).sort();
    for (const query of [
      "cart",
      "livecont",
      "cart-tax",
      "warenkorb",
      "q",
      "istan",
      "carton",
      "zz",
    ]) {
      const alone = await Promise.all(some.map((one) => find([one], query)));
      expect(await find(some, query)).toEqual(alone.flat().sort());
    }
  });

  it("asking again for the same letters goes through the names once, and other letters end a search", async () => {
    const names = Array.from({ length: 30_000 }, (_, i) => `src/cart${i}.js`);
    const project = source([], { named: byGit(names), lookAt: isFile });
    const search = createProjectFiles(project);
    const [, late] = await Promise.all([search.find("car"), search.find("cart29999")]);
    expect(late.entries.map((one) => one.name)).toEqual(["src/cart29999.js"]);
    const first = await search.find("cart");
    const second = await search.find("cart");
    expect(second.entries.slice(0, first.entries.length)).toEqual(first.entries);
  });
});

describe("the files of a chat", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const one of made.splice(0)) rmSync(one, { recursive: true, force: true });
  });
  const write = (at: string, names: readonly string[]): void => {
    for (const name of names) {
      mkdirSync(path.dirname(path.join(at, name)), { recursive: true });
      writeFileSync(path.join(at, name), `${name}\n`);
    }
  };
  /** A project on the disk, an hour old, with git where it is asked for. */
  const project = (names: readonly string[], leftOut?: string): string => {
    const at = mkdtempSync(path.join(tmpdir(), "omega-find-"));
    made.push(at);
    write(at, names);
    if (leftOut !== undefined) {
      writeFileSync(path.join(at, ".gitignore"), leftOut);
      git(at);
    }
    return at;
  };
  const git = (at: string): void => {
    for (const args of [
      ["init", "-q"],
      ["add", "-A"],
      ["-c", "user.name=p", "-c", "user.email=p@example.invalid", "commit", "-qm", "x"],
    ])
      execFileSync("git", args, { cwd: at, stdio: "ignore" });
  };
  const inChat = (at: string, names?: Parameters<typeof chatProjectFiles>[2]) =>
    chatProjectFiles(at, () => undefined, names, gitCheckIgnoredPaths);
  const call = (name: string, given: Record<string, string>) => ({
    role: "assistant" as const,
    content: "",
    toolCalls: [{ id: name, name, arguments: given }],
  });

  it("are in the list from the first moment, before the chat is ready", async () => {
    const at = project(["src/cart.js", "README.md", ".env", "secrets/key.txt"]);
    const files = inChat(at);
    expect(await files.listPathEntries(".")).toEqual([
      { name: "README.md", kind: "file" },
      { name: "src", kind: "directory" },
    ]);
    expect(names(await whole(files.findPaths, "cart"))).toEqual(["src/cart.js"]);
  });

  it("a folder outside the project waits for the chat, which knows whether it is open", async () => {
    const at = project(["src/cart.js"]);
    const other = { name: "plan.md", kind: "file" as const };
    let started = false;
    const looks = {
      listEntries: async () => [other],
      listFiles: async (): Promise<readonly string[]> => [],
    };
    const files = chatProjectFiles(at, () => (started ? looks : undefined));
    const listed = files.listPathEntries("../other");
    setTimeout(() => {
      started = true;
    }, 50);
    expect(await listed).toEqual([other]);
  });

  it("a name behind the first 10,000 of a folder is found by its start, where no search helps", async () => {
    const at = project(["src/cart.js"]);
    const other = project(["node_modules/zz-last.js"]);
    const store = path.join(at, "node_modules");
    mkdirSync(store);
    for (const folder of [store, other])
      for (let one = 0; one < 10_050; one += 1)
        writeFileSync(path.join(folder, `file-${String(one).padStart(5, "0")}.js`), "");
    for (const folder of [store, other]) writeFileSync(path.join(folder, "zebra.js"), "");
    // The chat has started, and this folder outside the project is open to it.
    const looks = {
      listEntries: async (folder: string) =>
        readdirSync(path.resolve(at, folder)).map((name) => ({ name, kind: "file" as const })),
      listFiles: async (): Promise<readonly string[]> => [],
    };
    for (const [files, folder] of [
      [inChat(at), "node_modules"],
      [chatProjectFiles(at, () => looks), path.relative(at, other)],
    ] as const) {
      const first = await files.listPathEntries(folder);
      expect([first.length, first.isCut]).toEqual([10_000, true]);
      expect(names({ entries: first })).not.toContain("zebra.js");
      const typed = await files.listPathEntries(folder, "zeb");
      expect([names({ entries: typed }), typed.isCut]).toEqual([["zebra.js"], undefined]);
      expect((await files.listPathEntries(folder, "file-")).isCut).toBe(true);
    }
    expect((await inChat(at).listPathEntries("src")).isCut).toBeUndefined();
  }, 60_000);

  it("a path with a very long run of slashes takes a moment", async () => {
    const at = project(["src/lib/cart.js"]);
    const slashes = "/".repeat(72_000);
    const asked: string[] = [];
    const looks = {
      listEntries: async (folder: string) => {
        asked.push(folder);
        return [{ name: "cart.js", kind: "file" as const }];
      },
      listFiles: async (): Promise<readonly string[]> => [],
    };
    const files = chatProjectFiles(at, () => looks);
    await whole(files.findPaths, "cart");
    const took = async (run: () => Promise<unknown>): Promise<number> => {
      const from = performance.now();
      await run();
      return performance.now() - from;
    };
    expect(await took(() => files.listPathEntries(`src${slashes}lib`))).toBeLessThan(1_000);
    expect(asked).toEqual([`src${slashes}lib`]);
    for (const query of [`none${slashes}cart.js`, `src${slashes}`, `${"a/".repeat(36_000)}b`])
      expect(await took(() => whole(files.findPaths, query)), query.slice(0, 5)).toBeLessThan(1_000);
    const there = `src${slashes}lib/cart.js`;
    expect(names(await whole(files.findPaths, there))).toEqual([there]);
  }, 60_000);

  it("what Omega has just made stands first, also in a folder that git leaves out", async () => {
    const at = project([".kit/sales.png", "docs/sales-plan.md"], "out/\n");
    const chat = namesOfChat(at, () => [
      { role: "user", content: "a chart" },
      { role: "assistant", content: "The chart is `out/sales.png`, the numbers `out/sales.csv`." },
    ]);
    write(at, ["out/sales.csv"]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    write(at, ["out/sales.png", "out/sales-of-the-server.log"]);
    const { entries } = await whole(inChat(at, chat).findPaths, "sales");
    expect(entries.map(({ name, why }) => [name, why])).toEqual([
      ["out/sales.png", "picture, made just now"],
      ["out/sales.csv", "table, made just now"],
      [".kit/sales.png", undefined],
      ["docs/sales-plan.md", undefined],
      ["out/sales-of-the-server.log", "left out by git"],
    ]);
  });

  it("after a build the source stays the first, and what was built stands behind it", async () => {
    const at = project(["src/cart.js", "src/cart/total.js", "docs/about.md"], "dist/\n");
    const built = ["dist/cart.js", "dist/cart.js.map", "dist/cart.d.ts", "dist/about.html"];
    for (const command of [
      "npm run build && ls dist",
      "esbuild src/cart.js --outfile=dist/cart.js && tsc -d --outFile dist/cart.d.ts && ls dist",
    ]) {
      const chat = namesOfChat(at, () => [
        { role: "assistant", content: "Built. `dist/cart.js` is 3 kB." },
      ]);
      chat.note(call("shell", { command }));
      write(at, built);
      const { entries } = await whole(inChat(at, chat).findPaths, "cart");
      expect(entries.map(({ name }) => name).slice(0, 3)).toEqual([
        "src/cart.js",
        "src/cart",
        "src/cart/total.js",
      ]);
      expect(entries.filter(({ name }) => name.startsWith("dist/"))).toEqual(
        ["dist/cart.js", "dist/cart.d.ts", "dist/cart.js.map"].map((name) => ({
          name,
          kind: "file",
          isLast: true,
          why: "left out by git",
        })),
      );
      expect(names(await whole(inChat(at, chat).findPaths, "about"))[0]).toBe("docs/about.md");
    }
  });

  it("what one looks at stands first when only its folder is named, unless git keeps the same name", async () => {
    const at = project(["public/logo.png", "src/plan.ts"], "dist/\nout/\n");
    const chat = namesOfChat(at, () => []);
    chat.note(call("shell", { command: "npm run build && python3 draw.py && ls dist out" }));
    write(at, ["dist/logo.png", "out/plan.png", "out/plan.log"]);
    const files = inChat(at, chat);
    const rows = async (query: string) =>
      (await whole(files.findPaths, query)).entries.map(({ name, why }) => [name, why]);
    expect(await rows("logo")).toEqual([
      ["public/logo.png", undefined],
      ["dist/logo.png", "left out by git"],
    ]);
    expect(await rows("plan")).toEqual([
      ["out/plan.png", "picture, made just now"],
      ["src/plan.ts", undefined],
      ["out/plan.log", "left out by git"],
    ]);
  });

  it("what the chat made and nothing in git has a name like it stands first, code too", async () => {
    const at = project(["docs/how-the-report-is-made.md"], "out/\n");
    const chat = namesOfChat(at, () => []);
    chat.note(call("shell", { command: "node sum.mjs > out/report.json" }));
    write(at, ["out/report.json"]);
    expect(names(await whole(inChat(at, chat).findPaths, "report"))).toEqual([
      "out/report.json",
      "docs/how-the-report-is-made.md",
    ]);
  });

  it("a chart that was made since the last time stands first, also when the same letters come in one go", async () => {
    const at = project([".kit/sales.png", "docs/sales-plan.md"], "out/\n");
    const chat = namesOfChat(at, () => []);
    const files = inChat(at, chat);
    expect(names(await whole(files.findPaths, "sales"))[0]).toBe(".kit/sales.png");
    // The step is known before its command has run.
    chat.note(call("shell", { command: "python3 draw.py > out/sales.png" }));
    expect(names(await whole(files.findPaths, "sales"))[0]).toBe(".kit/sales.png");
    write(at, ["out/sales.png"]);
    expect(names(await whole(files.findPaths, "sales"))[0]).toBe("out/sales.png");
  });

  it("a file that is named itself stands before hundreds that lie beside it, whatever their time", async () => {
    const many = Array.from({ length: 300 }, (_, at) => `out/sales-${1_000 + at}.png`);
    for (const isOld of [true, false]) {
      const at = project([".kit/sales.png"], "out/\n");
      if (isOld) write(at, many);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const chat = namesOfChat(at, () => [], Date.now() + (isOld ? 1_990 : 0));
      chat.note(call("shell", { command: "mkdir -p out && python3 draw.py > out/sales.png" }));
      if (!isOld) write(at, many);
      write(at, ["out/sales.png"]);
      const later = Date.now() / 1_000 + 60;
      if (isOld) utimesSync(path.join(at, "out/sales.png"), later, later);
      const { entries } = await whole(inChat(at, chat).findPaths, "sales");
      expect([entries[0]?.name, entries.length]).toEqual(["out/sales.png", 302]);
      expect(entries[0]?.why).toMatch(/^picture, made/u);
    }
  });

  it("a file that only a command names is one of them, and one that was there before is not", async () => {
    const at = project([".kit/sales.png"], "out/\n");
    const opened = Date.now() + 60_000; // everything on the disk is older than this chat
    const chat = namesOfChat(at, () => [], opened);
    chat.note(call("shell", { command: "mkdir -p out && cp .kit/sales.png out/sales.png" }));
    write(at, ["out/sales.png"]);
    const before = await whole(inChat(at, chat).findPaths, "sales");
    expect(names(before)).toEqual([".kit/sales.png", "out/sales.png"]);
    utimesSync(path.join(at, "out/sales.png"), opened / 1_000 + 60, opened / 1_000 + 60);
    const after = await whole(inChat(at, chat).findPaths, "sales");
    expect(names(after)).toEqual(["out/sales.png", ".kit/sales.png"]);
  });

  it("one that Omega changed is not called new", async () => {
    const at = project(["src/cart.js"], "out/\n");
    const chat = namesOfChat(at, () => []);
    chat.note(call("edit_file", { path: "src/cart.js", oldString: "a", newString: "b" }));
    write(at, ["src/cart.js"]);
    const { entries } = await whole(inChat(at, chat).findPaths, "cart");
    expect(entries[0]?.why).toBe("changed just now");
  });

  it("every file is found: left out by git, in a repository inside, and where git leaves out the whole project", async () => {
    const at = project(["src/a.js", "logs/today.log", "vendor/lib/deep.js"], "logs/\nshops/\n");
    write(at, ["shops/mine/src/basket.js", "nested/inner.js"]);
    git(path.join(at, "nested"));
    const files = inChat(at);
    expect((await whole(files.findPaths, "today")).entries).toEqual([
      expect.objectContaining({ name: "logs/today.log", isLast: true, why: "left out by git" }),
    ]);
    expect(names(await whole(files.findPaths, "inner"))).toEqual(["nested/inner.js"]);
    const shop = inChat(path.join(at, "shops/mine"));
    expect((await whole(shop.findPaths, "basket")).entries).toEqual([
      { name: "src/basket.js", kind: "file" },
    ]);
    expect(await shop.listPathEntries(".")).toEqual([{ name: "src", kind: "directory" }]);
  });

  it("a repository that git keeps as one name is searched too, and a list of them that is a link is not read", async () => {
    const at = project(["src/a.js"], "out/\n");
    write(at, ["lib/deep/inner.js"]);
    git(path.join(at, "lib"));
    writeFileSync(path.join(at, ".gitmodules"), '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n');
    git(at);
    expect(execFileSync("git", ["ls-files", "lib"], { cwd: at, encoding: "utf8" })).toBe("lib\n");
    expect(names(await whole(inChat(at).findPaths, "inner"))).toEqual(["lib/deep/inner.js"]);
    if (process.platform === "win32") return;
    rmSync(path.join(at, ".gitmodules"));
    symlinkSync("/dev/zero", path.join(at, ".gitmodules"));
    expect(names(await whole(inChat(at).findPaths, "inner"))).toEqual([]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "what the list of repositories names is read only where it is a folder of the project",
    async () => {
      const at = project(["src/a.js"], "out/\n");
      const other = project(["deep/b.js"]);
      symlinkSync(other, path.join(at, "lib"));
      writeFileSync(path.join(at, ".gitmodules"), '[submodule "lib"]\n\tpath = lib\n');
      git(at);
      // Who reads it cannot, and says so.
      chmodSync(other, 0);
      const found = await whole(inChat(at).findPaths, "zebra");
      chmodSync(other, 0o755);
      expect(found.all).toBe(true);
    },
  );

  it("a folder shows what git leaves out behind the others", async () => {
    const at = project(["src/a.js", "zebra.md"], "out/\n");
    write(at, ["out/sales.png"]);
    const files = inChat(at);
    expect(await files.listPathEntries(".")).toEqual([
      { name: ".gitignore", kind: "file" },
      { name: "out", kind: "directory", isLast: true, why: "left out by git" },
      { name: "src", kind: "directory" },
      { name: "zebra.md", kind: "file" },
    ]);
    expect((await files.listPathEntries("out")).map(({ name }) => name)).toEqual(["sales.png"]);
  });

  it("a name stands there once and as the disk has it, also when the answer writes it in another way", async () => {
    const disk = ["README.md", "src/Cart.js", ".env", "out/Verkäufe März.png".normalize("NFD")];
    const oneForm = (name: string): string => name.normalize("NFC").toLowerCase();
    const onDisk = (name: string): string | undefined =>
      disk.find((one) => oneForm(one) === oneForm(name));
    // Such as most Macs have it: readme.md and README.md are one file there.
    const mac = (read: readonly string[]) =>
      source([], {
        named: byGit(read),
        lookAt: async (one) => {
          const is = onDisk(one);
          if (is === undefined) return undefined;
          // Only the right spelling of a closed name is known to be closed.
          return one === ".env" ? { kind: "closed" } : { kind: "file", madeAt: 9, changedAt: 9 };
        },
        spelled: async (one) => onDisk(one),
      });
    const said = ["readme.md", "SRC/cart.js", ".ENV", "out/verkäufe märz.png"];
    const chat = { names: () => new Set(said), isEdited: () => false, since: () => 5 };
    // Read already, and so new that the names do not have it yet.
    for (const read of [disk, ["a.js"]]) {
      const files = createProjectFiles(mac(read), chat);
      const rows = async (query: string) => names(await whole(files.find, query));
      expect(await rows("readme")).toEqual(["README.md"]);
      expect(await rows("cart")).toEqual(["src/Cart.js"]);
      expect(await rows("env")).toEqual([]);
      expect(await rows(".ENV")).toEqual([]);
      expect(await rows("rz.png")).toEqual([disk[3]]);
    }
  });

  it.skipIf(process.platform !== "linux")(
    "two files whose names differ only in capital letters are two rows where the disk has both",
    async () => {
      const at = project(["Makefile", "makefile", "docs/Plan.md"], "out/\n");
      const chat = namesOfChat(at, () => [
        { role: "assistant", content: "See `./makefile`, `docs/plan.md` and `docs/Plan.md`." },
      ]);
      write(at, ["makefile", "docs/Plan.md"]);
      const files = inChat(at, chat);
      expect(names(await whole(files.findPaths, "makefile"))).toEqual(["Makefile", "makefile"]);
      expect(names(await whole(files.findPaths, "plan"))).toEqual(["docs/Plan.md"]);
    },
  );

  it("what stays closed is never a row, and the answer says it is there", async () => {
    const at = project([".env", ".ssh/id", "secrets/token.txt", "src/a.js", "src/.ssh/id"]);
    const chat = namesOfChat(at, () => [
      { role: "assistant", content: "See `.env`, `secrets/token.txt` and `.ssh/id`." },
    ]);
    for (const files of [inChat(at), inChat(at, chat)]) {
      for (const query of [".env", "token", "secrets/token.txt", ".ssh", "id"])
        expect(names(await whole(files.findPaths, query))).toEqual([]);
      const nothing = async (query: string) => (await whole(files.findPaths, query)).nothing;
      // The second one is for a small window.
      expect(await nothing(".env")).toEqual([
        ".env stays closed. Enter sends it as you wrote it.",
        ".env stays closed. Enter sends it.",
      ]);
      // There is no such file: what is closed is the folder.
      expect((await nothing("secrets/nope"))?.[0]).toMatch(/^secrets stays closed\./u);
      expect(await nothing("zebra")).toEqual([
        "Nothing found for “zebra”. Enter sends it as you wrote it.",
        "Nothing found. Enter sends it.",
      ]);
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a folder that may not be read is told",
    async () => {
      const at = project(["src/a.js", "locked/b.js"]);
      chmodSync(path.join(at, "locked"), 0);
      const found = await whole(inChat(at).findPaths, "zebra");
      chmodSync(path.join(at, "locked"), 0o755);
      expect([found.all, found.nothing?.[0]]).toEqual([
        false,
        expect.stringContaining("not every folder could be read"),
      ]);
    },
  );
});
