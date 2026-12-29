import { describe, expect, it } from "vitest";
import {
  buildEndpointTurnFailure,
  endpointTrouble,
  ownEndpointInUse,
  type OwnEndpoint,
} from "./own-endpoint-failure.js";
import { noteConnectedAddress } from "./custom-providers/connected-address.js";

const fetchFailed = (code: string, more: Record<string, unknown> = {}): TypeError =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error(`failed ${code}`), { code, ...more }),
  });
const PROXY: OwnEndpoint = { name: "deadproxy", address: "127.0.0.1:18399" };
const failure = (error: Error, endpoint?: OwnEndpoint, backend = "deadproxy") =>
  buildEndpointTurnFailure({ message: error.message, error, endpoint, backend, model: "m" });

describe("a server of the person's own that does not answer", () => {
  it("names the address and the refused connection, and never the network", () => {
    const { cause, fix } = failure(
      fetchFailed("ECONNREFUSED", { address: "127.0.0.1", port: 18399 }),
      PROXY,
    );
    expect(cause).toEqual({
      kind: "unreachable",
      detail: "fetch failed: nothing is listening at 127.0.0.1:18399 (connection refused)",
    });
    expect(fix).toBe(
      "deadproxy at 127.0.0.1:18399 refused the connection. Start the server there, or correct its address, then run this command again.",
    );
  });

  it("takes the address from the settings when the error has none, and does not say that nothing listens", () => {
    const { cause, fix } = failure(fetchFailed("ECONNRESET"), PROXY);
    expect(cause.detail).toBe(
      "fetch failed: 127.0.0.1:18399 closed the connection before it answered (ECONNRESET)",
    );
    expect(fix).toContain("Check that the server is still running");
  });

  it.each([
    ["ENOTFOUND", "the name of llm.example.test did not resolve (ENOTFOUND)"],
    ["ETIMEDOUT", "the connection to llm.example.test timed out (ETIMEDOUT)"],
    ["EHOSTUNREACH", "there is no route to llm.example.test (EHOSTUNREACH)"],
    ["ECONNREFUSED", "llm.example.test refused the connection (ECONNREFUSED)"],
  ])("says what happened to an address elsewhere: %s", (code, what) => {
    const { cause, fix } = failure(fetchFailed(code), { name: "llm", address: "llm.example.test" });
    expect(cause.detail).toBe(`fetch failed: ${what}`);
    expect(fix).toContain("llm at llm.example.test");
    expect(fix).not.toContain("network connection");
  });

  it("says no cause that the error does not give", () => {
    const { cause, fix } = failure(new TypeError("fetch failed"), { name: "deadproxy" });
    expect(cause.detail).toBe("fetch failed");
    expect(fix).toContain("Omega could not reach deadproxy. Check that the server is running");
  });

  it("knows an address on this computer without a provider of the person's own", () => {
    const { fix } = failure(
      fetchFailed("ECONNREFUSED", { address: "::1", port: 8080 }),
      undefined,
      "openai",
    );
    expect(fix).toContain("The server at [::1]:8080 refused the connection.");
  });

  it("keeps the command that starts Ollama, and names the address", () => {
    const { cause, fix, next } = failure(
      fetchFailed("ECONNREFUSED", { address: "127.0.0.1", port: 11434 }),
      undefined,
      "ollama",
    );
    expect(cause.detail).toContain("127.0.0.1:11434");
    expect(fix).toContain("ollama serve");
    expect(next).toContain("ollama serve");
  });

  it("leaves a vendor on the internet, a refused key and a bad certificate as they were", () => {
    expect(
      failure(fetchFailed("ENOTFOUND", { hostname: "api.openai.com" }), undefined, "openai").fix,
    ).toBe(
      "Omega could not reach openai. Check the network connection, then run this command again.",
    );
    expect(
      endpointTrouble("401 Unauthorized", new Error("401 Unauthorized"), PROXY),
    ).toBeUndefined();
    expect(
      endpointTrouble("fetch failed", fetchFailed("SELF_SIGNED_CERT_IN_CHAIN"), PROXY),
    ).toBeUndefined();
  });

  it("shows host and port of an added provider, never its path or password", () => {
    noteConnectedAddress("my-llm", "http://person:pw@127.0.0.1:4000/secret-path/v1");
    expect(ownEndpointInUse("my-llm", undefined, {})).toEqual({
      name: "my-llm",
      address: "127.0.0.1:4000",
    });
    expect(ownEndpointInUse("openai", undefined, {})).toBeUndefined();
    expect(
      ownEndpointInUse("anthropic", undefined, { ANTHROPIC_BASE_URL: "http://localhost:9000/x" }),
    ).toEqual({
      name: "anthropic",
      address: "localhost:9000",
    });
  });
});
