import { chmod, chown, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureAgentsOmegaDirGitignore } from "./omega-dir-gitignore.js";

describe.skipIf(process.platform === "win32")("the rights of a project's .omega", () => {
  let folder: string;
  beforeEach(async () => {
    folder = path.join(await mkdtemp(path.join(tmpdir(), "omega-dir-owner-")), ".omega");
    await mkdir(folder);
    await chmod(folder, 0o755);
  });
  afterEach(() => rm(path.dirname(folder), { recursive: true, force: true }));

  it("become private when it is this user's", async () => {
    expect(await ensureAgentsOmegaDirGitignore(folder)).toBe(true);
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
  });

  it.runIf(process.getuid?.() === 0)(
    "stay as they are for root when it is another user's",
    async () => {
      await chown(folder, 1001, 1001);
      expect(await ensureAgentsOmegaDirGitignore(folder)).toBe(true);
      expect((await stat(folder)).mode & 0o777).toBe(0o755);
    },
  );
});
