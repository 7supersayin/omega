/**
 * Pictures from Google's Gemini image models on Vertex AI. They took the place of Imagen, whose models Google ended there on
 * 2026-06-30, and take a chat request instead of `:predict`: one picture for each request, sometimes with a text beside it.
 *
 *   POST https://aiplatform.googleapis.com/v1/projects/{project}/locations/global/publishers/google/models/{model}:generateContent
 *
 * docs.cloud.google.com/vertex-ai/generative-ai/docs/multimodal/image-generation, read 2026-12-25.
 */
import { pathSegment, vertexPath } from "./path-segment.js";
import { sameHostFetch } from "./same-host-fetch.js";
import { createServiceAccountTokenSource, type ServiceAccount } from "./vertex-auth.js";
import type { GeneratedImage, ImageGenerateOptions, ImageProvider } from "./vertex-imagen.js";
import { guardVertexTokenSource, maskSentBearerTokens } from "./vertex-token-guard.js";

/** Options for `createVertexGeminiImageProvider`. */
export interface VertexGeminiImageProviderOptions {
  /** The service-account key that mints the access token. Needed unless `tokenSource` is given. */
  readonly serviceAccount?: ServiceAccount;
  /** The Google Cloud project id the request is billed to. */
  readonly project: string;
  /**
   * Where the model runs: `"global"`, or for some models `"us"` or `"eu"`. Regions such as `"us-central1"` have none of them.
   *
   * @default "global"
   */
  readonly location?: string;
  /**
   * A Gemini image model id, such as `"gemini-3.1-flash-image"` for pictures larger than 1K.
   *
   * @default "gemini-3.1-flash-lite-image"
   */
  readonly model?: string;
  /** The Vertex AI REST API version in the endpoint path. Default: `"v1"`. */
  readonly apiVersion?: string;
  /** The `fetch` used for the requests and, when no `tokenSource` is given, the token exchange. Default: the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Your own access-token function. Default: mint from `serviceAccount`. */
  readonly tokenSource?: () => Promise<string>;
}

interface Answer {
  readonly candidates?: readonly {
    readonly finishReason?: string;
    readonly content?: {
      readonly parts?: readonly {
        readonly text?: string;
        /** A draft that the model made while it thought. Google does not bill it as a picture. */
        readonly thought?: boolean;
        readonly inlineData?: { readonly mimeType?: string; readonly data?: string };
      }[];
    };
  }[];
  readonly promptFeedback?: { readonly blockReason?: string };
}

/** How many requests of one `generateImages` call run at the same time. */
const AT_ONCE = 4;

/**
 * An image provider for Google's Gemini image models on Vertex AI. It makes no request until `generateImages` is called, and
 * then one for each picture of `sampleCount`, four at a time: each is billed. Fewer pictures come back when Google refuses
 * some, and an error only when it refuses all; that error holds up to 300 characters of what the model said, which can repeat
 * the prompt. `negativePrompt` goes into the prompt, as these models have no parameter for it.
 */
export function createVertexGeminiImageProvider(
  options: VertexGeminiImageProviderOptions,
): ImageProvider {
  const { project, location = "global", model = "gemini-3.1-flash-lite-image" } = options;
  const { apiVersion = "v1", serviceAccount, tokenSource } = options;
  if (serviceAccount === undefined && tokenSource === undefined) {
    throw new Error("createVertexGeminiImageProvider needs a serviceAccount or a tokenSource.");
  }
  const fetchImpl = sameHostFetch(options.fetch ?? fetch);
  const token = guardVertexTokenSource(
    tokenSource ??
      createServiceAccountTokenSource(
        serviceAccount!,
        options.fetch !== undefined ? { fetch: options.fetch } : {},
      ),
    tokenSource !== undefined ? "tokenSource" : "serviceAccount",
    "createVertexGeminiImageProvider",
  );
  const host =
    location === "global"
      ? "aiplatform.googleapis.com"
      : location === "us" || location === "eu"
        ? `aiplatform.${location}.rep.googleapis.com`
        : `${location}-aiplatform.googleapis.com`;
  const url = `https://${host}/${apiVersion}/${vertexPath(project, location)}/publishers/google/models/${pathSegment(model, "model")}:generateContent`;

  /** One request. Google can answer with more than one picture. */
  const draw = async (
    text: string,
    aspectRatio: string | undefined,
  ): Promise<readonly GeneratedImage[]> => {
    const accessToken = await token();
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"],
          ...(aspectRatio !== undefined ? { imageConfig: { aspectRatio } } : {}),
        },
      }),
    });
    if (!response.ok) {
      throw new Error(
        `vertex gemini image request failed: ${response.status} ${maskSentBearerTokens(await response.text())}`,
      );
    }
    const { candidates = [], promptFeedback } = (await response.json()) as Answer;
    const parts = candidates.flatMap(({ content }) => content?.parts ?? []);
    const images = parts.flatMap(({ inlineData, thought }) =>
      thought !== true && inlineData?.data
        ? [
            {
              bytes: new Uint8Array(Buffer.from(inlineData.data, "base64")),
              mime: inlineData.mimeType ?? "image/png",
            },
          ]
        : [],
    );
    if (images.length > 0) return images;
    const reason = promptFeedback?.blockReason ?? candidates[0]?.finishReason ?? "no reason given";
    const said = parts.map(({ text: words, thought }) => (thought === true ? "" : (words ?? "")));
    throw new Error(
      `vertex gemini image returned no image (${reason})${said.join("").trim() === "" ? "" : `: ${said.join("").trim().slice(0, 300)}`}`,
    );
  };

  return {
    id: `vertex-gemini-image:${model}`,
    async generateImages(
      prompt: string,
      { aspectRatio, negativePrompt, sampleCount = 1 }: ImageGenerateOptions = {},
    ): Promise<readonly GeneratedImage[]> {
      if (!Number.isSafeInteger(sampleCount) || sampleCount < 1) {
        throw new RangeError(`sampleCount must be a whole number from 1 (got ${sampleCount}).`);
      }
      const text = negativePrompt ? `${prompt}\n\nDo not show: ${negativePrompt}` : prompt;
      const images: GeneratedImage[] = [];
      // An answer can bring two pictures, so the pictures that are still missing count too.
      for (
        let left = sampleCount;
        left > 0;
        left = Math.min(left - AT_ONCE, sampleCount - images.length)
      ) {
        const answers = await Promise.allSettled(
          Array.from({ length: Math.min(left, AT_ONCE) }, () => draw(text, aspectRatio)),
        );
        // A picture that came is paid, so one refusal does not lose the others.
        const came = answers.flatMap((answer) =>
          answer.status === "fulfilled" ? answer.value : [],
        );
        images.push(...came);
        const refused = answers.find((answer) => answer.status === "rejected");
        if (images.length === 0 && refused !== undefined) throw refused.reason;
        if (came.length === 0) break; // refused all: the rest would be too
      }
      return images.slice(0, sampleCount);
    },
  };
}
