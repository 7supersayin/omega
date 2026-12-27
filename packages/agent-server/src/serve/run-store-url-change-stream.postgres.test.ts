// `omega serve --run-store-url`: the project change stream names a run's thread, which a page finds the answering run by, also
// for a run another server started. What it says in full is in packages/studio (changes/change-stream.postgres.test.ts); this
// is the server as it opens the store itself. Runs only when OMEGA_TEST_POSTGRES_URL names a database; the URL is not printed.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyStudioChangeFrame,
  EMPTY_STUDIO_PROJECT_STATE,
  parseStudioChangeFrame,
  StudioClient,
} from "@omega/studio-protocol/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startAgentServer, type AgentServerHandle } from "./agent-server.js";
import { mintServeToken } from "./token.js";

const FIXTURE = fileURLToPath(new URL("../../fixtures/serve-fixture", import.meta.url));
const url = process.env.OMEGA_TEST_POSTGRES_URL;
const handles: AgentServerHandle[] = [];
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "omega-serve-change-stream-url-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

async function serve(): Promise<StudioClient> {
  const token = mintServeToken();
  const storePath = path.join(dir, `${Math.random().toString(36).slice(2)}.sqlite`);
  const handle = await startAgentServer({
    projectPath: FIXTURE,
    port: 0,
    token,
    storePath,
    runStoreUrl: url!,
  });
  handles.push(handle);
  return new StudioClient({ baseUrl: handle.url, token });
}

describe.skipIf(url === undefined || url === "")(
  "project change stream on a Postgres run store (OMEGA_TEST_POSTGRES_URL)",
  () => {
    beforeEach(async () => {
      const { dropPostgresStudioRunStoreSchema: drop } = (await import(
        "@omega/studio/testing"
      )) as unknown as {
        dropPostgresStudioRunStoreSchema(url: string, schema: string): Promise<void>;
      };
      await drop(url!, "omega_studio");
    });

    it("names the thread of a run, started on this server or on another", async () => {
      const [a, b] = [await serve(), await serve()];
      const page = { state: EMPTY_STUDIO_PROJECT_STATE, frames: 0 };
      const stream = b.openStream(
        "/studio/v1/changes/stream",
        {
          onFrame: (frame) => {
            const change = parseStudioChangeFrame(frame);
            if (change === undefined) return;
            page.state = applyStudioChangeFrame(page.state, change);
            page.frames += 1;
          },
        },
        true,
      );
      const done = stream.done.catch(() => undefined);
      try {
        await expect.poll(() => page.frames, { timeout: 10_000 }).toBeGreaterThan(0);
        for (const server of [a, b]) {
          const thread = await server.createThread({ name: "change-stream" });
          const run = await server.runOnThread(thread.id, {
            entry: "greet",
            input: { name: "Ada" },
          });
          await expect
            .poll(() => page.state.runs[run.id]?.threadId, { timeout: 10_000 })
            .toBe(thread.id);
          await expect
            .poll(() => page.state.threads[thread.id], { timeout: 10_000 })
            .toMatchObject({ lastRunId: run.id, lastRunStatus: "succeeded" });
        }
      } finally {
        stream.close();
        await done;
      }
    }, 60_000);
  },
);
