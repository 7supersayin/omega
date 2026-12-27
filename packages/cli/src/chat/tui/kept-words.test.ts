/** What of a typed text may be kept on the disk. */
import { afterEach, expect, it, vi } from "vitest";
import { asItIsKept } from "./kept-words.js";

const KEY = ["sk", "ant", "api03", "Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7"].join("-");
afterEach(() => vi.unstubAllEnvs());

it("ordinary words stay as they are, with their lines", () => {
  expect(asItIsKept('fix the "login" page\nand C:\\new\\table')).toBe(
    'fix the "login" page\nand C:\\new\\table',
  );
});

it("a key stands in its short form, and alone it is not kept", () => {
  expect(asItIsKept(`use ${KEY} for the login page`)).toMatch(
    /^use sk-••••\S{4} for the login page$/u,
  );
  expect(asItIsKept(KEY)).toBeUndefined();
});

it("a password from the environment is masked, a plain word is none", () => {
  vi.stubEnv("SHOP_DB_PASSWORD", "zebra!42x");
  vi.stubEnv("OTHER_DB_PASSWORD", "postgres");
  const kept = asItIsKept("log in with zebra!42x at postgres")!;
  expect(kept).not.toContain("zebra!42x");
  expect(kept).toMatch(/^log in with .+ at postgres$/u);
});
