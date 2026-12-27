import { describe, expect, it } from "vitest";
import {
  createVertexGeminiImageProvider,
  type VertexGeminiImageProviderOptions,
} from "./vertex-gemini-image.js";

const picture = (name: string, more: object = {}) => ({
  inlineData: { mimeType: "image/jpeg", data: Buffer.from(name).toString("base64") },
  ...more,
});
const answer = (parts: object[], more: object = {}) =>
  Response.json({
    candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }],
    ...more,
  });

/** A provider whose requests get `answers` in turn, the last one again and again. */
function google(
  answers: (() => Response)[],
  options: Partial<VertexGeminiImageProviderOptions> = {},
) {
  const sent: { url: string; authorization: string | null; body: Record<string, unknown> }[] = [];
  const provider = createVertexGeminiImageProvider({
    project: "my-project",
    tokenSource: async () => "ya29.test",
    fetch: (async (url: unknown, init: RequestInit) => {
      const authorization = new Headers(init.headers).get("authorization");
      sent.push({ url: String(url), authorization, body: JSON.parse(String(init.body)) });
      return answers[Math.min(sent.length, answers.length) - 1]!();
    }) as typeof fetch,
    ...options,
  });
  return { provider, sent };
}
const names = (images: readonly { bytes: Uint8Array }[]) =>
  images.map(({ bytes }) => Buffer.from(bytes).toString());

describe("createVertexGeminiImageProvider", () => {
  it("asks Google's global address for one picture and returns its bytes and type", async () => {
    const { provider, sent } = google([
      () =>
        answer([{ text: "Here it is." }, picture("draft", { thought: true }), picture("a cat")]),
    ]);
    const images = await provider.generateImages("A cat.", { aspectRatio: "16:9" });
    expect(names(images)).toEqual(["a cat"]); // neither the text nor the draft
    expect(images[0]?.mime).toBe("image/jpeg");
    expect(provider.id).toBe("vertex-gemini-image:gemini-3.1-flash-lite-image");
    expect(sent).toEqual([
      {
        url: "https://aiplatform.googleapis.com/v1/projects/my-project/locations/global/publishers/google/models/gemini-3.1-flash-lite-image:generateContent",
        authorization: "Bearer ya29.test",
        body: {
          contents: [{ role: "user", parts: [{ text: "A cat." }] }],
          generationConfig: {
            responseModalities: ["TEXT", "IMAGE"],
            imageConfig: { aspectRatio: "16:9" },
          },
        },
      },
    ]);
  });

  it("leaves the shape to the model when none is asked for, and puts what to avoid into the prompt", async () => {
    const { provider, sent } = google([() => answer([picture("a cat")])]);
    await provider.generateImages("A cat.", { negativePrompt: "dogs" });
    expect(sent[0]?.body).toEqual({
      contents: [{ role: "user", parts: [{ text: "A cat.\n\nDo not show: dogs" }] }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
    });
  });

  it.each([
    ["us", "aiplatform.us.rep.googleapis.com"],
    ["eu", "aiplatform.eu.rep.googleapis.com"],
    ["europe-west4", "europe-west4-aiplatform.googleapis.com"],
  ])("knows the address of %s", async (location, host) => {
    const { provider, sent } = google([() => answer([picture("a cat")])], {
      location,
      model: "gemini-3.1-flash-image",
      apiVersion: "v1beta1",
    });
    await provider.generateImages("A cat.");
    expect(sent[0]?.url).toBe(
      `https://${host}/v1beta1/projects/my-project/locations/${location}/publishers/google/models/gemini-3.1-flash-image:generateContent`,
    );
  });

  it("sends one request for each picture, and keeps those that came when another is refused", async () => {
    const refused = () => answer([], { candidates: [{ finishReason: "IMAGE_SAFETY" }] });
    const { provider, sent } = google([
      () => answer([picture("one"), picture("one more")]),
      refused,
      () => answer([picture("three")]),
    ]);
    expect(names(await provider.generateImages("A cat.", { sampleCount: 3 }))).toEqual([
      "one",
      "one more",
      "three",
    ]);
    expect(sent).toHaveLength(3);
    const many = google([() => answer([picture("one"), picture("one more")])]);
    expect(names(await many.provider.generateImages("A cat."))).toEqual(["one"]);
    expect(await many.provider.generateImages("A cat.", { sampleCount: 9 })).toHaveLength(9);
    expect(many.sent).toHaveLength(1 + 5); // four answers with two pictures each, then one more
    await expect(provider.generateImages("A cat.", { sampleCount: 0 })).rejects.toThrow(
      /whole number from 1 \(got 0\)/u,
    );
  });

  it("asks for four pictures at a time, and for no more when four in a row are refused", async () => {
    let [open, most, asked] = [0, 0, 0];
    const slow = (refuseFrom: number) =>
      createVertexGeminiImageProvider({
        project: "my-project",
        tokenSource: async () => "ya29.test",
        fetch: (async () => {
          asked += 1;
          const refuse = asked > refuseFrom;
          open += 1;
          most = Math.max(most, open);
          await new Promise((resolve) => setTimeout(resolve, 1));
          open -= 1;
          return refuse ? new Response("slow down", { status: 429 }) : answer([picture("one")]);
        }) as typeof fetch,
      });
    expect(await slow(99).generateImages("A cat.", { sampleCount: 10 })).toHaveLength(10);
    expect([asked, most]).toEqual([10, 4]);
    asked = 0;
    expect(await slow(6).generateImages("A cat.", { sampleCount: 100 })).toHaveLength(6);
    expect(asked).toBe(12); // 4 came, 2 of 4 came, none of 4 came
    asked = 0;
    await expect(slow(0).generateImages("A cat.", { sampleCount: 100 })).rejects.toThrow(/429/u);
    expect(asked).toBe(4);
  });

  it.each<[string, () => Response, RegExp]>([
    [
      "the picture is refused",
      () => answer([], { candidates: [{ finishReason: "IMAGE_SAFETY" }] }),
      /no image \(IMAGE_SAFETY\)$/u,
    ],
    [
      "the prompt is refused",
      () => Response.json({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }),
      /no image \(PROHIBITED_CONTENT\)$/u,
    ],
    [
      "the model answers in words",
      () => answer([{ text: "Which cat do you mean?" }]),
      /no image \(STOP\): Which cat do you mean\?$/u,
    ],
    ["the answer is empty", () => Response.json({}), /no image \(no reason given\)$/u],
    [
      "Google refuses the request",
      () => new Response("no such model", { status: 404 }),
      /request failed: 404 no such model$/u,
    ],
  ])("says why there is no picture when %s", async (_name, reply, message) => {
    await expect(google([reply]).provider.generateImages("A cat.")).rejects.toThrow(message);
  });

  it("needs a key or a token of the caller", () => {
    expect(() => createVertexGeminiImageProvider({ project: "p" })).toThrow(
      /needs a serviceAccount or a tokenSource/u,
    );
  });
});
