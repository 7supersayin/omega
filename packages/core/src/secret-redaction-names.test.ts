import { expect, it, vi } from "vitest";
import * as ownFields from "./own-fields.js";
import { isSensitiveSecretFieldName } from "./secret-redaction.js";

vi.mock("./own-fields.js", async (original) => {
  const real = await original<typeof import("./own-fields.js")>();
  return { ...real, regExpReplace: vi.fn(real.regExpReplace) };
});

it("works out the plain form of a name once, and judges it as before each time", () => {
  const names = [
    "PATH",
    "OPENAI_API_KEY",
    "Push-Token",
    "secretRef",
    "HOME",
    "client secret",
    "monkey",
  ];
  const judged = names.map((name) => isSensitiveSecretFieldName(name));
  expect(judged).toEqual([false, true, true, false, false, true, false]);
  const replaced = vi.mocked(ownFields.regExpReplace).mock.calls.length;
  for (let message = 0; message < 10; message += 1) {
    expect(names.map((name) => isSensitiveSecretFieldName(name))).toEqual(judged);
  }
  expect(vi.mocked(ownFields.regExpReplace).mock.calls.length).toBe(replaced);
});
