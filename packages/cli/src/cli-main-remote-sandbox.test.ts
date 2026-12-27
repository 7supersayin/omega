import { afterEach, describe, expect, it } from "vitest";
import { listRemoteSandboxProviders, resetRemoteSandboxProvidersForTests } from "@omega/core";
import { main } from "./cli-main.js";

describe("omega CLI entry and sandbox.mode 'remote'", () => {
  afterEach(() => resetRemoteSandboxProvidersForTests());

  it.each([
    ["a command registers the E2B and Daytona providers, so any spec the process runs can use them", ["runs", "--help"], ["daytona", "e2b"]],
    ["the help runs no spec and registers none", ["--help"], []]
  ])("%s", async (_title, args, providers) => {
    resetRemoteSandboxProvidersForTests();
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await main(args);
    } finally {
      process.stdout.write = write;
    }
    expect(listRemoteSandboxProviders()).toEqual(providers);
  });
});
