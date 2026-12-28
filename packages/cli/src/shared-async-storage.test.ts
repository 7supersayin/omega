import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { describe, expect, it } from "vitest";
import { copiesEachStorage, sharedAsyncStorage } from "./shared-async-storage.js";

const Shared = sharedAsyncStorage();
const pause = () => new Promise((resolve) => setTimeout(resolve, 1));

describe("sharedAsyncStorage", () => {
  it("keeps the values of many storages apart, through promises, timers and one inside the other", async () => {
    const storages = Array.from({ length: 5 }, () => new Shared<string>());
    const values = () => storages.map((storage) => storage.getStore());
    expect(values()).toEqual([undefined, undefined, undefined, undefined, undefined]);
    await storages[0]!.run("a", async () => {
      await pause();
      const beside = storages[1]!.run("b", async () => {
        await pause();
        return await storages[0]!.run("c", async () => {
          await pause();
          return values();
        });
      });
      expect(values()).toEqual(["a", undefined, undefined, undefined, undefined]);
      expect(await beside).toEqual(["c", "b", undefined, undefined, undefined]);
      expect(values()).toEqual(["a", undefined, undefined, undefined, undefined]);
      expect(
        await storages[0]!.exit(async () => {
          await pause();
          return values();
        }),
      ).toEqual([undefined, undefined, undefined, undefined, undefined]);
    });
    expect(values()).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("hands arguments and results on, and errors", () => {
    const storage = new Shared<number>();
    expect(storage.run(2, (by: number) => by * storage.getStore()!, 21)).toBe(42);
    expect(() =>
      storage.run(1, () => {
        throw new Error("no");
      }),
    ).toThrow("no");
    expect(storage.getStore()).toBeUndefined();
  });

  it("sets a value for the rest of an async path, and forgets it", async () => {
    const storage = new Shared<string>();
    const other = new Shared<string>();
    await other.run("o", async () => {
      storage.enterWith("x");
      await pause();
      expect([storage.getStore(), other.getStore()]).toEqual(["x", "o"]);
      storage.disable();
      await pause();
      expect([storage.getStore(), other.getStore()]).toEqual([undefined, "o"]);
    });
  });

  it("keeps at the end of a run what another storage was given inside it, as Node does", async () => {
    const results = [];
    for (const Storage of [AsyncLocalStorage, Shared]) {
      const [storage, other] = [new Storage<string>(), new Storage<string>()];
      const values = () => [storage.getStore(), other.getStore()];
      const seen: unknown[] = [];
      await storage.run("a", async () => {
        storage.run("b", () => {
          other.enterWith("x");
          storage.enterWith("c");
          seen.push(values());
        });
        seen.push(values());
        await pause();
        seen.push(values());
        try {
          storage.run("d", () => {
            other.enterWith("y");
            throw new Error("no");
          });
        } catch {
          seen.push(values());
        }
        storage.exit(() => {
          seen.push(values());
          other.enterWith("z");
        });
        seen.push(values());
      });
      results.push(seen);
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[1]).toEqual([
      ["c", "x"],
      ["a", "x"],
      ["a", "x"],
      ["a", "y"],
      [undefined, "y"],
      ["a", "z"],
    ]);
  });

  it("goes along with bound functions and async resources", () => {
    const storage = new Shared<string>();
    const [bound, resource, snapshot] = storage.run(
      "then",
      () =>
        [
          Shared.bind(() => storage.getStore()),
          new AsyncResource("TEST"),
          Shared.snapshot(),
        ] as const,
    );
    storage.run("now", () => {
      expect(bound()).toBe("then");
      expect(resource.runInAsyncScope(() => storage.getStore())).toBe("then");
      expect(snapshot(() => storage.getStore())).toBe("then");
      expect(storage.getStore()).toBe("now");
    });
  });

  it("is an AsyncLocalStorage, with the value for paths that have none", () => {
    const Named = Shared as unknown as new (
      options: object,
    ) => AsyncLocalStorage<string> & { readonly name: string };
    const storage = new Named({ defaultValue: "none", name: "mine" });
    expect(storage).toBeInstanceOf(AsyncLocalStorage);
    expect([storage.getStore(), storage.name]).toEqual(["none", "mine"]);
    expect(storage.run(undefined as never, () => storage.getStore())).toBeUndefined();
  });

  it("is for Node before 24", () => {
    expect(["22.18.0", "23.1.0", "24.0.0", "26.1.0"].map(copiesEachStorage)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});

// A guard on the cost itself: with a hundred storages in use, a promise costs about what it does with one.
it.skipIf(!copiesEachStorage())(
  "makes promises as cheap with a hundred storages as with one",
  { timeout: 60_000 },
  async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "shared-async-"));
    try {
      const { outputFiles } = await esbuild.build({
        entryPoints: [fileURLToPath(new URL("./shared-async-storage.ts", import.meta.url))],
        bundle: true,
        platform: "node",
        format: "cjs",
        target: "node22",
        write: false,
      });
      writeFileSync(path.join(folder, "shared.cjs"), outputFiles[0]!.text);
      writeFileSync(
        path.join(folder, "used.mjs"),
        'import { AsyncLocalStorage } from "node:async_hooks";\nexport const storages = Array.from({ length: 100 }, () => new AsyncLocalStorage());\n',
      );
      writeFileSync(
        path.join(folder, "cost.cjs"),
        `if (process.argv[2] === "shared") require("./shared.cjs").useSharedAsyncStorage();
import("./used.mjs").then(async ({ storages }) => {
  for (const storage of storages) storage.run(1, () => {});
  const once = async () => { const from = performance.now(); for (let i = 0; i < 100_000; i += 1) await i; return performance.now() - from; };
  await once();
  console.log(Math.min(await once(), await once(), await once()));
});
`,
      );
      const cost = (how: string) =>
        Number(
          spawnSync(process.execPath, [path.join(folder, "cost.cjs"), how], { encoding: "utf8" })
            .stdout,
        );
      const [each, shared] = [cost("each"), cost("shared")];
      expect(shared).toBeGreaterThan(0);
      expect(shared).toBeLessThan(each / 3);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
