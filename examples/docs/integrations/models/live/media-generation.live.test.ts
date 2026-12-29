// Media generation live smoke: one picture and one Text-to-Speech clip on Google Cloud. Media calls are
// billed for each, so the live run needs an explicit opt-in on top of the key file, and is skipped otherwise.
// The docs runner always skips it, even with both set, so CI never
// calls Vertex AI.
//
//   OMEGA_VERTEX_CREDS=/path/to/key.json OMEGA_LIVE_MEDIA=1 node --import tsx --test examples/docs/integrations/models/live/media-generation.live.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createVertexGeminiImageProvider, createVertexTtsProvider, resolveVertexCredentialsPath } from "@omega/core";
import { liveGate } from "./smoke.ts";

const NEEDS = [["OMEGA_VERTEX_CREDS", "OMEGA_VERTEX_SA", "GOOGLE_APPLICATION_CREDENTIALS"], "OMEGA_LIVE_MEDIA"] as const;
const gate = liveGate("media generation", NEEDS);

/** The URL of each request, answered with a clip and a picture of a few stand-in bytes. */
function standIn(urls: string[]): typeof fetch {
  return async (input) => {
    const url = String(input);
    urls.push(url);
    const data = Buffer.from("media").toString("base64");
    const body = { audioContent: data, candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data } }] } }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("media live smoke, keyless: Text-to-Speech on its own host, a picture on the global one", async () => {
  const urls: string[] = [];
  const serviceAccount = { client_email: "stand-in@example.com", private_key: "unused: tokenSource answers" };
  const shared = { serviceAccount, tokenSource: async () => "t", project: "p", location: "us-central1", fetch: standIn(urls) };
  const speech = await createVertexTtsProvider(shared).generateAudio("Open at nine.", { kind: "speech" });
  assert.equal(speech.bytes.length > 0, true);
  const { location: _region, ...global } = shared;
  const [picture] = await createVertexGeminiImageProvider(global).generateImages("A red cube.");
  assert.equal(picture!.bytes.length > 0, true);
  assert.deepEqual(urls, [
    "https://texttospeech.googleapis.com/v1/text:synthesize",
    "https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-3.1-flash-lite-image:generateContent"
  ]);
  assert.deepEqual(liveGate("media generation", NEEDS, {}).missing, ["OMEGA_VERTEX_CREDS or OMEGA_VERTEX_SA or GOOGLE_APPLICATION_CREDENTIALS", "OMEGA_LIVE_MEDIA"]);
});

test("media live smoke: one picture and one speech clip", { skip: gate.skip, timeout: 180_000 }, async () => {
  const serviceAccount = JSON.parse(readFileSync(resolveVertexCredentialsPath()!, "utf8")) as { client_email: string; private_key: string; project_id: string };
  const google = { serviceAccount, project: process.env.GOOGLE_CLOUD_PROJECT ?? serviceAccount.project_id };
  const [picture] = await createVertexGeminiImageProvider(google).generateImages("A plain red cube on a white table.");
  console.log(`picture: ${picture!.mime}, ${picture!.bytes.length} bytes`);
  assert.ok(picture!.bytes.length > 1000);
  const speech = await createVertexTtsProvider({ ...google, location: "us-central1" }).generateAudio("The lighthouse opens at nine.", { kind: "speech" });
  console.log(`speech: ${speech.mime}, ${speech.bytes.length} bytes`);
  assert.ok(speech.bytes.length > 1000);
});
