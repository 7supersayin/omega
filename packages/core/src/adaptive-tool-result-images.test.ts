import { expect, it } from "vitest";
import { createOpenAIAdaptiveProvider } from "./index.js";

const agent = {
  id: "a",
  name: "a",
  instructions: "Look at the page.",
  model: "claude-sonnet-5-6",
  tools: [],
  modalities: ["text" as const],
};
const request = {
  agent,
  messages: [
    { role: "user" as const, content: "try the page" },
    {
      role: "assistant" as const,
      content: "",
      toolCalls: [{ id: "t1", name: "try_page", arguments: {} }],
    },
    {
      role: "tool" as const,
      toolCallId: "t1",
      name: "try_page",
      content: [
        { type: "text" as const, text: "ready" },
        { type: "image" as const, data: "AA==", mimeType: "image/jpeg" },
      ],
    },
  ],
  tools: [],
  modalities: ["text" as const],
};

it("sends a tool's image on Chat Completions only when it is told to, also after the Responses API was missing", async () => {
  const sent: { url: string; body: string }[] = [];
  const provider = (model: string, more: { toolResultImageBridge?: "user-message" } = {}) =>
    createOpenAIAdaptiveProvider({
      id: model,
      model,
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "k",
      env: {},
      ...more,
      fetch: (async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), body: String(init?.body) });
        if (String(url).endsWith("/responses")) return new Response("{}", { status: 404 });
        return Response.json({
          id: "c",
          model,
          choices: [
            { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
        });
      }) as unknown as typeof fetch,
    });
  const off = provider("claude-sonnet-5-6");
  expect(off.toolResultMedia).toEqual([]);
  const on = provider("claude-sonnet-5-6", { toolResultImageBridge: "user-message" });
  expect(on.toolResultMedia).toEqual(["image"]);
  await on.generate(request);
  expect(sent.at(-1)!.body).toContain("data:image/jpeg;base64,AA==");
  // A newer model of OpenAI on a server that has only Chat Completions.
  const falls = provider("gpt-6", { toolResultImageBridge: "user-message" });
  await falls.generate(request);
  expect(sent.slice(-2).map(({ url }) => url.split("/v1/")[1])).toEqual([
    "responses",
    "chat/completions",
  ]);
  expect(sent.at(-1)!.body).toContain("data:image/jpeg;base64,AA==");
  expect(falls.toolResultMedia).toEqual(["image"]);
});
