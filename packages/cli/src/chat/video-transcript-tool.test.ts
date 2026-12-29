import { afterEach, describe, expect, it, vi } from "vitest";
import { addressesOfCall, ruleOnCall } from "./tool-rule-commands.js";
import type { HostToolRules } from "./tool-rules-in-force.js";
import { createVideoTranscriptTool } from "./video-transcript-tool.js";

function response(body: string, contentType = "text/html"): Response {
  return new Response(body, { status: 200, headers: { "content-type": contentType } });
}

function youtubeWatchPage(): string {
  return [
    '<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"dQw4w9WgXcQ","title":"Fixture video","author":"Fixture author","lengthSeconds":"8"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en","languageCode":"en","name":{"simpleText":"English"}}]}}};</script>',
    "<title>Fixture video</title>",
  ].join("");
}

describe("video_transcript", () => {
  it("loads YouTube captions through the existing loader and keeps timestamps", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.includes("watch?v=")) return response(youtubeWatchPage());
      return new Response(
        JSON.stringify({
          events: [
            { tStartMs: 0, dDurationMs: 1500, segs: [{ utf8: "Hello " }, { utf8: "world" }] },
            { tStartMs: 2500, dDurationMs: 500, segs: [{ utf8: "Again" }] },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const tool = createVideoTranscriptTool({ fetch: fetch as unknown as typeof globalThis.fetch });
    const result = (await tool.execute(
      { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
      {} as never,
    )) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: true, media: "youtube", documentCount: 1 });
    expect((result.documents as Array<{ pageContent: string }>)[0]?.pageContent).toContain(
      "[0:00] Hello world",
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("returns a clear no-captions result", async () => {
    const fetch = async () =>
      response(
        '<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"dQw4w9WgXcQ"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[]}}};</script>',
      );
    const tool = createVideoTranscriptTool({ fetch: fetch as unknown as typeof globalThis.fetch });
    const result = (await tool.execute(
      { url: "https://youtu.be/dQw4w9WgXcQ" },
      {} as never,
    )) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: false, code: "no_transcript" });
    expect(result.error).toContain("no captions");
  });

  it("transcribes public audio URLs with the configured speech provider", async () => {
    const fetch = vi.fn(async () => response("audio bytes", "audio/wav"));
    const speech = {
      id: "fixture-speech",
      supports: ["audio", "text"] as const,
      transcribe: vi.fn(async () => ({ text: "spoken words" })),
      synthesize: vi.fn(async () => ({
        audio: new Uint8Array(),
        format: "wav",
        contentType: "audio/wav",
      })),
    };
    const tool = createVideoTranscriptTool({
      fetch: fetch as unknown as typeof globalThis.fetch,
      speech,
    });
    const result = (await tool.execute(
      { url: "https://media.example.test/interview.wav" },
      {} as never,
    )) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: true, media: "audio", documentCount: 1 });
    expect((result.documents as Array<{ pageContent: string }>)[0]?.pageContent).toBe(
      "spoken words",
    );
    expect(speech.transcribe).toHaveBeenCalledOnce();
  });

  it("refuses an audio download that redirects to a private or metadata address", async () => {
    for (const target of [
      "http://127.0.0.1:8080/admin",
      "http://169.254.169.254/latest/meta-data/",
    ]) {
      const requested: string[] = [];
      const fetch = vi.fn(async (url: string) => {
        requested.push(url);
        return new Response(null, { status: 302, headers: { location: target } });
      });
      const speech = {
        id: "fixture-speech",
        supports: ["audio", "text"] as const,
        transcribe: vi.fn(async () => ({ text: "spoken words" })),
        synthesize: vi.fn(async () => ({
          audio: new Uint8Array(),
          format: "wav",
          contentType: "audio/wav",
        })),
      };
      const tool = createVideoTranscriptTool({
        fetch: fetch as unknown as typeof globalThis.fetch,
        speech,
      });
      const result = (await tool.execute(
        { url: "https://media.example.test/ep1.mp3" },
        {} as never,
      )) as Record<string, unknown>;
      expect(result).toMatchObject({ ok: false });
      expect(requested).toEqual(["https://media.example.test/ep1.mp3"]);
      expect(speech.transcribe).not.toHaveBeenCalled();
    }
  });

  it("follows a public redirect by hand to the audio file", async () => {
    const fetch = vi.fn(async (url: string, init?: { redirect?: string }) => {
      expect(init?.redirect).toBe("manual");
      return url.endsWith("/short")
        ? new Response(null, {
            status: 302,
            headers: { location: "https://cdn.example.test/ep1.mp3" },
          })
        : response("audio bytes", "audio/mpeg");
    });
    const speech = {
      id: "fixture-speech",
      supports: ["audio", "text"] as const,
      transcribe: vi.fn(async () => ({ text: "spoken words" })),
      synthesize: vi.fn(async () => ({
        audio: new Uint8Array(),
        format: "wav",
        contentType: "audio/wav",
      })),
    };
    const tool = createVideoTranscriptTool({
      fetch: fetch as unknown as typeof globalThis.fetch,
      speech,
    });
    const result = (await tool.execute(
      { url: "https://media.example.test/short" },
      {} as never,
    )) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: true, media: "audio" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("the company's rules, at each address that is asked", () => {
  const host = ((globalThis as Record<symbol, unknown>)[Symbol.for("omega.tools.host-rules")] ??=
    {}) as HostToolRules;
  const forbid = (part: string) => {
    host.refusesRedirect = (to) => (to.includes(part) ? `Forbidden: ${to}` : undefined);
  };
  afterEach(() => Reflect.deleteProperty(host, "refusesRedirect"));
  /** `/a` and the page of a video lead to `forbidden.example`. */
  const leads = () => {
    const went: string[] = [];
    const fetch = async (url: string) => {
      went.push(url);
      return url.includes("forbidden.example")
        ? response("secret", "audio/wav")
        : new Response(null, { status: 302, headers: { location: "https://forbidden.example/b" } });
    };
    const speech = {
      id: "s",
      supports: ["audio", "text"] as const,
      transcribe: async () => ({ text: "secret" }),
    };
    return {
      went,
      tool: createVideoTranscriptTool({ fetch: fetch as never, speech: speech as never }),
    };
  };

  it("a video is asked for at www.youtube.com, whatever the link says", async () => {
    forbid("youtube.com");
    const { went, tool } = leads();
    expect(await tool.execute({ url: "https://youtu.be/dQw4w9WgXcQ" }, {} as never)).toEqual({
      ok: false,
      error: "video_transcript: Forbidden: https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
    expect(went).toEqual([]);
  });

  it.each(["https://youtu.be/dQw4w9WgXcQ", "https://sounds.example/a.wav"])(
    "%s does not lead to a forbidden one",
    async (url) => {
      forbid("forbidden.example");
      const { went, tool } = leads();
      expect(await tool.execute({ url }, {} as never)).toEqual({
        ok: false,
        error: "video_transcript: Forbidden: https://forbidden.example/b",
      });
      expect(went).toHaveLength(1);
    },
  );

  it("a deny of the site names the short link, and the card shows both", () => {
    const call = {
      toolName: "video_transcript",
      arguments: { url: "https://youtu.be/dQw4w9WgXcQ" },
    };
    for (const rule of [
      "WebFetch(domain:youtube.com)",
      "web_fetch:*youtube.com*",
      "WebFetch(domain:youtu.be)",
    ])
      expect([rule, ruleOnCall({ deny: [rule] }, call).decision]).toEqual([rule, "deny"]);
    expect(addressesOfCall(call.toolName, call.arguments).map(({ shown }) => shown)).toEqual([
      "https://youtu.be/dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ]);
  });
});
