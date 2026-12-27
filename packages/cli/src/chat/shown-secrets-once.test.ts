import { beforeEach, expect, it, vi } from "vitest";

const masked = vi.hoisted(() => ({ count: 0 }));
vi.mock("@omega/core", async (original) => {
  const core = await original<typeof import("@omega/core")>();
  return {
    ...core,
    redactSecretsInText: (...given: Parameters<typeof core.redactSecretsInText>) => {
      masked.count += 1;
      return core.redactSecretsInText(...given);
    },
  };
});

const { withoutShownSecrets } = await import("./shown-secrets.js");

beforeEach(() => {
  masked.count = 0;
});

it("searches a result of a tool once, however many parts of the screen show it", () => {
  const text = `export const price = (item) => item.price * 2; // ${"row ".repeat(200)}`;
  const first = withoutShownSecrets(text);
  const once = masked.count;
  expect(once).toBeGreaterThan(0);
  for (let at = 0; at < 4; at += 1) expect(withoutShownSecrets(text)).toBe(first);
  expect(masked.count).toBe(once);
});

it("keeps the two ways to show a path apart", () => {
  const text = "cat /home/operator/.ssh/id_ed25519 and /home/operator/notes.txt";
  const shown = withoutShownSecrets(text);
  const inLog = withoutShownSecrets(text, "masked");
  expect(inLog).not.toBe(shown);
  expect([withoutShownSecrets(text), withoutShownSecrets(text, "masked")]).toEqual([shown, inLog]);
});

it("still masks a secret the second time", () => {
  const text = `TOKEN=${"sk-ant-"}api03-${"Ab3".repeat(12)} is in this line`;
  expect(withoutShownSecrets(text)).toContain("[redacted]");
  expect(withoutShownSecrets(text)).toBe(withoutShownSecrets(text));
  expect(withoutShownSecrets(text)).not.toContain("Ab3Ab3");
});
