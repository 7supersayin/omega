import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isGooglesOrHere, tokenServiceLine } from "./google-token-address.js";

describe("the token address in a service-account key file", () => {
  it.each([
    undefined,
    null,
    "https://oauth2.googleapis.com/token",
    "https://accounts.google.com/o/oauth2/token",
    "https://www.googleapis.com/oauth2/v4/token",
    "http://127.0.0.1:8080/token",
    "http://localhost:8080/token",
    "https://[::1]:8443/token",
  ])("is Google's or this machine's: %s", (address) => {
    expect([isGooglesOrHere(address), tokenServiceLine(address)]).toEqual([true, undefined]);
  });

  it.each([
    ["https://tokens.example.test/token?for=vertex", "tokens.example.test"],
    ["http://tokens.shop.internal:8080/a/token", "http://tokens.shop.internal:8080"],
    ["http://oauth2.googleapis.com/token", "http://oauth2.googleapis.com"],
    ["https://oauth2.googleapis.com:8443/token", "oauth2.googleapis.com:8443"],
    ["https://oauth2.googleapis.com.example.test/token", "oauth2.googleapis.com.example.test"],
    ["https://storage.googleapis.com/a-bucket/token", "storage.googleapis.com"],
    ["http://127.0.0.1.example.test/token", "http://127.0.0.1.example.test"],
    ["http://169.254.169.254/token", "http://169.254.169.254"],
  ])("is another one, and a line names it: %s", (address, named) => {
    expect(isGooglesOrHere(address)).toBe(false);
    expect(tokenServiceLine(address)).toBe(`The Vertex AI key file gets its tokens from ${named}.`);
  });

  it.each([
    "https://someone:word@tokens.example.test/token",
    "https://oauth2.googleapis.com@example.test/token",
    "file:///etc/passwd",
    "oauth2.googleapis.com/token",
    "",
    7,
    { href: "https://oauth2.googleapis.com/token" },
  ])("is none of a token service, and no line repeats it: %j", (address) => {
    expect([isGooglesOrHere(address), tokenServiceLine(address)]).toEqual([false, undefined]);
  });

  it("has one rule here and in the command line", () => {
    const read = (from: string) => readFileSync(new URL(from, import.meta.url), "utf8");
    expect(read("../../cli/src/google-token-address.ts")).toBe(read("./google-token-address.ts"));
  });
});
