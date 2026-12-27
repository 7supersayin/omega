/** The process record on a disk that loses the contents of every file that nobody waited for, as a power cut can do. */
import {
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadProcessKernel, type PreemptibleProcessKernel } from "./durable-process-kernel.js";
import {
  type PersistenceSyncIoForTesting,
  runWithPersistenceSyncIoForTest,
} from "./persistence.js";

vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  return {
    ...actual,
    linkSync: vi.fn(actual.linkSync),
    renameSync: vi.fn(actual.renameSync),
  };
});

let dir: string;
let at: number;
let clock: number;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "omega-power-cut-"));
  at = Date.parse("2026-01-02T03:04:05.000Z");
  clock = 1_000_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const call of [linkSync, renameSync]) vi.mocked(call).mockReset(); // back to the real ones
  rmSync(dir, { recursive: true, force: true });
});

const failsWith =
  (code: string, syscall = "fsync") =>
  (): never => {
    throw Object.assign(new Error(`fixture ${code}`), { code, syscall });
  };

/** The number of a file is too large for a plain number on Windows. */
const seen = (fd: number) => fstatSync(fd, { bigint: true });
/** Windows cannot flush a folder. */
const folder = process.platform === "win32" ? 0 : 1;
const file = 1;

/** `overrides`: what this file system does in another way. */
function disk(overrides: Partial<PersistenceSyncIoForTesting> = {}) {
  const file = path.join(dir, "kernel.snapshot.json");
  const copy = `${file}.bak`;
  /** The files that the disk has, by their number: a rename changes the name and not the number. */
  const kept = new Set<bigint>();
  let flushes = 0;
  const io: Partial<PersistenceSyncIoForTesting> = {
    openSync: (name, flags, mode) => {
      const fd = openSync(name, flags, mode);
      if ((flags & constants.O_CREAT) !== 0) kept.delete(seen(fd).ino); // a number can come again
      return fd;
    },
    // Only noted: a real flush takes long beside other tests, and process-record-copy.test.ts makes real ones.
    fsyncSync: (fd) => {
      if (!seen(fd).isDirectory()) kept.add(seen(fd).ino);
      flushes += 1;
    },
    ...overrides,
  };
  const on = <T>(run: () => T): T => runWithPersistenceSyncIoForTest(io, run);
  const has = (name: string): boolean =>
    existsSync(name) && kept.has(statSync(name, { bigint: true }).ino);
  return {
    file,
    copy,
    on,
    has,
    boot: (): PreemptibleProcessKernel =>
      on(() => loadProcessKernel({ snapshotPath: file, now: () => at })),
    /** How many flushes a piece of work waited for. */
    waits: (work: () => unknown): number => {
      const before = flushes;
      on(work);
      return flushes - before;
    },
    /** What is there was written by a program that waited for nothing. */
    wroteAllBefore: (): void => kept.clear(),
    cutThePower: (): void => {
      for (const name of [file, copy]) if (existsSync(name) && !has(name)) writeFileSync(name, "");
      clock = 0;
    },
    states: (name: string): Record<string, string> =>
      Object.fromEntries(
        JSON.parse(readFileSync(name, "utf8")).processes.map(
          ({ ref, status }: { ref: { id: string }; status: string }) => [ref.id, status],
        ),
      ),
  };
}

const passes = (ms: number): void => {
  at += ms;
  clock += ms;
};

/** Without those that are new and did nothing yet. */
const started = (states: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(states).filter(([, status]) => status !== "starting"));

function three({ boot, on }: ReturnType<typeof disk>): PreemptibleProcessKernel {
  const kernel = boot();
  on(() => {
    for (const id of ["one", "two", "three"]) {
      kernel.spawn({ id, identity: { role: "worker" } });
      kernel.start(id);
    }
  });
  return kernel;
}

describe("the process record after a power cut", () => {
  it("still knows who was stopped and who was paused, also when the last file is empty", () => {
    const pc = disk();
    const kernel = three(pc);
    pc.on(() => {
      kernel.stop("one", { reason: "by hand" });
      kernel.pause("two", { reason: "by hand" });
      for (let beat = 0; beat < 10; beat += 1) {
        passes(20);
        kernel.heartbeat("three");
      }
    });
    pc.cutThePower();
    expect(readFileSync(pc.file, "utf8")).toBe("");
    const after = pc.boot();
    expect(after.listProcesses().map(({ ref, status }) => `${ref.id} ${status}`)).toEqual([
      "one stopped",
      "two paused",
      "three running",
    ]);
    // The copy that took over is on the disk as well: a second cut right away takes nothing.
    expect(pc.has(pc.file)).toBe(true);
  });

  it("waits for the disk at each change of a state and not at a heartbeat or a cost", () => {
    const pc = disk();
    const kernel = three(pc);
    expect(pc.waits(() => kernel.pause("one"))).toBe(file + folder);
    expect(pc.waits(() => kernel.resume("one"))).toBe(file + folder);
    expect(pc.waits(() => kernel.requestStop("one"))).toBe(file + folder);
    // One that is new did nothing yet. Its start stores both.
    expect(pc.waits(() => kernel.spawn({ id: "four", identity: { role: "worker" } }))).toBe(0);
    expect(pc.waits(() => kernel.start("four"))).toBe(file + folder);
    expect(pc.waits(() => kernel.heartbeat("two"))).toBe(0);
    expect(pc.waits(() => kernel.recordSpend("two", { costUsd: 1 }))).toBe(0);
  });

  it.each([
    ["both clocks", () => passes(5_000)],
    ["a clock of the record that stands still", () => (clock += 5_000)],
    ["a clock of the machine that was set back", () => (at -= 3_600_000)],
  ])("waits at least once in five seconds: %s", (_, wait) => {
    const pc = disk();
    const kernel = three(pc);
    passes(4_900);
    expect(pc.waits(() => kernel.heartbeat("two"))).toBe(0);
    wait();
    expect(pc.waits(() => kernel.heartbeat("two"))).toBe(file + folder);
    expect(pc.waits(() => kernel.heartbeat("two"))).toBe(0);
  });

  it("waits for the copy too where the file system has no hard links, so that it is a file of its own", () => {
    const pc = disk();
    const kernel = three(pc);
    vi.mocked(linkSync).mockImplementation(failsWith("EPERM", "link"));
    pc.on(() => kernel.stop("one"));
    expect(pc.waits(() => kernel.heartbeat("two"))).toBe(file);
    expect(pc.has(pc.copy)).toBe(true);
    expect(pc.waits(() => kernel.heartbeat("two"))).toBe(0);
    pc.cutThePower();
    expect(pc.boot().getProcess("one")?.status).toBe("stopped");
  });

  const beats = (kernel: PreemptibleProcessKernel): void => {
    for (let beat = 0; beat < 3; beat += 1) {
      passes(20);
      kernel.heartbeat("two");
    }
  };

  it("keeps a stop also while another program holds the copy", async () => {
    const pc = disk();
    const kernel = three(pc);
    pc.on(() => kernel.stop("one"));
    const real = (await vi.importActual<typeof import("node:fs")>("node:fs")).renameSync;
    vi.mocked(renameSync).mockImplementation((from, to) =>
      to === pc.copy ? failsWith("EPERM", "rename")() : real(from, to),
    );
    pc.on(() => beats(kernel));
    pc.cutThePower();
    expect(pc.boot().getProcess("one")?.status).toBe("stopped");
  });

  it.each([
    ["no room for the new file", { writeSync: failsWith("ENOSPC", "write") }],
    ["no file can be opened", { openSync: failsWith("EMFILE", "open") }],
    ["the new file cannot take its place", { renameSync: failsWith("EIO", "rename") }],
  ])("keeps a stop also when a write after it fails: %s", (_, io) => {
    const pc = disk();
    const kernel = three(pc);
    pc.on(() => kernel.stop("one"));
    expect(() => runWithPersistenceSyncIoForTest(io, () => kernel.heartbeat("two"))).toThrow(
      "fixture",
    );
    pc.on(() => beats(kernel));
    pc.cutThePower();
    expect(pc.boot().getProcess("one")?.status).toBe("stopped");
  });

  it("can be read after each step of a long life, with every state as it was", () => {
    let seed = 11;
    const pick = (count: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % count;
    };
    const pc = disk();
    let kernel = three(pc);
    let born = 0;
    for (let step = 0; step < 600; step += 1) {
      passes([5, 40, 900, 6_000][pick(4)]!);
      const all = kernel.listProcesses();
      const { ref, status } = all[pick(all.length)]!;
      pc.on(() => {
        const what = pick(12);
        if (what === 0) kernel.spawn({ id: `new-${(born += 1)}`, identity: { role: "worker" } });
        else if (status === "starting") kernel.start(ref.id);
        else if (status === "paused") kernel.resume(ref.id);
        else if (status !== "running") return;
        else if (what === 1) kernel.pause(ref.id);
        else if (what === 2) kernel.stop(ref.id);
        else if (what < 7) kernel.recordSpend(ref.id, { costUsd: 0.01 });
        else kernel.heartbeat(ref.id);
      });
      const survivor = pc.has(pc.file) ? pc.file : pc.copy;
      expect(pc.has(survivor), `step ${step}`).toBe(true);
      const now = Object.fromEntries(kernel.listProcesses().map((one) => [one.ref.id, one.status]));
      expect(started(pc.states(survivor)), `step ${step}`).toEqual(started(now));
      if (step % 100 === 99) kernel = pc.boot(); // another program goes on with it
    }
  });

  it("takes over a record of an earlier version, which waited for nothing, as before", () => {
    const pc = disk();
    three(pc);
    const earlier = readFileSync(pc.file, "utf8");
    rmSync(pc.copy);
    pc.wroteAllBefore();
    expect(pc.has(pc.file)).toBe(false);
    const kernel = pc.boot();
    pc.on(() => kernel.heartbeat("one"));
    expect(readFileSync(pc.copy, "utf8")).toBe(earlier);
    expect([pc.has(pc.copy), pc.has(pc.file)]).toEqual([true, true]);
  });
});

describe("a file system that cannot wait for the disk", () => {
  const cannot: [string, Partial<PersistenceSyncIoForTesting>][] = [
    ["for a file", { fsyncSync: failsWith("EINVAL") }],
  ];
  if (folder > 0) {
    cannot.push([
      "for a folder",
      {
        openSync: (name, flags, mode) => {
          if (name === dir) return failsWith("EACCES", "open")();
          return openSync(name, flags, mode);
        },
      },
    ]);
  }
  it.each(cannot)("%s: every save goes on, and the copy is one save older, as before", (_, io) => {
    const pc = disk(io);
    const kernel = three(pc);
    for (const costUsd of [1, 2, 3]) {
      const before = readFileSync(pc.file, "utf8");
      pc.on(() => kernel.recordSpend("one", { costUsd }));
      expect(readFileSync(pc.copy, "utf8")).toBe(before);
    }
    pc.on(() => kernel.stop("two"));
    expect(pc.boot().getProcess("two")?.status).toBe("stopped");
    expect(pc.boot().getProcess("one")?.spend.costUsd).toBe(6);
    // Nor does it stop the start when a copy has to take over.
    writeFileSync(pc.file, "");
    expect(pc.boot().getProcess("one")?.spend.costUsd).toBe(6);
  });

  it.each(["EIO", "ENOSPC"])(
    "is not one whose disk fails for a while (%s): all goes on, and the copy stays the last whole one",
    (code) => {
      const pc = disk();
      const kernel = three(pc);
      const whole = readFileSync(pc.file, "utf8");
      runWithPersistenceSyncIoForTest({ fsyncSync: failsWith(code) }, () => {
        kernel.stop("one");
        passes(5_000);
        kernel.heartbeat("two");
        kernel.recordSpend("two", { costUsd: 1 });
      });
      expect(pc.states(pc.file)["one"]).toBe("stopped");
      expect(readFileSync(pc.copy, "utf8")).toBe(whole);
      // The disk works again: the next wait stores the stop, which nobody has to give a second time.
      passes(5_000);
      expect(pc.waits(() => kernel.heartbeat("two"))).toBe(file + folder);
      pc.cutThePower();
      expect(pc.boot().getProcess("one")?.status).toBe("stopped");
    },
  );

  it.each(["EIO", "EINVAL"])("does not keep a server from starting with the copy (%s)", (code) => {
    const pc = disk();
    three(pc);
    writeFileSync(pc.file, "");
    const kernel = runWithPersistenceSyncIoForTest({ fsyncSync: failsWith(code) }, () => {
      const after = loadProcessKernel({ snapshotPath: pc.file, now: () => at });
      after.stop("one");
      return after;
    });
    expect(kernel.getProcess("one")?.status).toBe("stopped");
    expect(pc.boot().getProcess("one")?.status).toBe("stopped");
  });

  it("does not turn a stop that is in the file into an error when only the folder fails", () => {
    const pc = disk();
    const kernel = three(pc);
    let count = 0;
    const io = {
      fsyncSync: (fd: number) => ((count += 1) > file ? failsWith("EIO")() : fsyncSync(fd)),
    };
    runWithPersistenceSyncIoForTest(io, () => kernel.stop("one"));
    expect(count).toBe(file + folder);
    expect(pc.boot().getProcess("one")?.status).toBe("stopped");
  });
});
