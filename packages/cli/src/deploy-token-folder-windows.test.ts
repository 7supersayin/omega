// The folder of a deployment's access token where a folder's mode cannot be set: Windows refuses it with EPERM.
import type * as Fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { controlPlaneTokenStore } from "./deploy-control-plane-token.js";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>();
  return {
    ...fs,
    fchmodSync: (fd: number, mode: number) => {
      if (process.platform === "win32" && fs.fstatSync(fd).isDirectory())
        throw Object.assign(new Error("EPERM: operation not permitted, fchmod"), { code: "EPERM" });
      fs.fchmodSync(fd, mode);
    },
  };
});

const { platform } = process;
const roots: string[] = [];
afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("keeps the token and finds it again on Windows", () => {
  const root = mkdtempSync(path.join(tmpdir(), "omega-token-folder-"));
  roots.push(root);
  Object.defineProperty(process, "platform", { value: "win32" });
  const store = controlPlaneTokenStore(root, "https://control.example", "support-bot");
  const file = store.save("made-up-access-token", "dep_1");
  expect(store.existingFile("dep_1")).toBe(file);
});
