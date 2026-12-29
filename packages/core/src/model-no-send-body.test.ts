import { expect, it, vi } from "vitest";
import { trackModelAttemptRequest } from "./model-no-send.js";
import { createRetryingModelProvider } from "./model-retry.js";
import { completed, physical, REQUEST } from "./t0-replay.fixture.js";

it("reads a request body once, however many scopes stand around the request", async () => {
  const body = JSON.stringify({
    model: "a-model",
    messages: [{ role: "user", content: "a long conversation" }],
  });
  const read = vi.spyOn(JSON, "parse");
  try {
    const inner = createRetryingModelProvider(
      physical(async () => {
        trackModelAttemptRequest(
          { method: "POST", body },
          "https://api.example.com/v1/chat/completions",
        ).responded();
        return completed();
      }),
      { maxRetries: 1, sleep: async () => {} },
    );
    await createRetryingModelProvider(inner, { maxRetries: 1, sleep: async () => {} }).generate(
      REQUEST,
    );
    expect(read.mock.calls.filter(([text]) => text === body).length).toBeLessThanOrEqual(1);
  } finally {
    read.mockRestore();
  }
});
