import { describe, expect, it } from "vitest";
import { accountRows, accountSteps, accountTitle, isOnlyKeys, signInName } from "./account-rows.js";
import type { TuiModelOption } from "./types.js";

describe("a server that was added with its address", () => {
  const own: TuiModelOption = {
    vendor: "local-8317",
    label: "127.0.0.1:8317",
    defaultModel: "m",
    configured: true,
    via: "connect",
    authMode: "apiKey",
  };
  const address = (vendor: string): string | undefined =>
    vendor === own.vendor ? "http://127.0.0.1:8317/v1" : undefined;

  it("is called by its address, and not by the name that commands use", () => {
    const [, row] = accountRows({ options: [own], isInUse: () => true, env: {}, address });
    expect(row).toMatchObject({ words: "127.0.0.1:8317", more: "a server that you added" });
    expect(accountTitle(own, address(own.vendor))).toBe("127.0.0.1:8317");
  });

  it("can be tested, given another key and removed", () => {
    expect(accountSteps(own, true, address(own.vendor)).map(({ id }) => id)).toEqual([
      "test",
      "sign-in",
      "sign-out",
    ]);
    expect(accountSteps(own, false, address(own.vendor)).map(({ id }) => id)).toEqual([
      "use",
      "test",
      "sign-in",
      "sign-out",
    ]);
    expect(isOnlyKeys([signInName(own.vendor, undefined, address(own.vendor))])).toBe(true);
  });
});
