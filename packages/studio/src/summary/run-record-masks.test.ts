// A run's title is cut to one line while its record is made, before the reply masks the rest. So the values of the
// deployment's shared mask set are loaded first, as the reply loads them: another server may have stored one just now.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { StudioRunListItem, StudioRunView } from "@omega/studio-protocol";
import { StudioSecretValues } from "../http/redaction.js";
import type { StudioServerState } from "../routes/route.js";
import { StudioDevStore } from "../store/dev-store.js";
import { withStudioRunRecord, withStudioRunRecords } from "./run-record.js";

const VALUE = "first-line-made-up\nsecond-line-made-up";
let dir: string;
let devStore: StudioDevStore;
beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "omega-studio-run-record-masks-"));
  devStore = await StudioDevStore.open({ location: path.join(dir, "studio.sqlite") });
});
afterAll(() => {
  devStore.close();
  rmSync(dir, { recursive: true, force: true });
});

function stateWith(fresh: (secrets: StudioSecretValues) => Promise<void>): StudioServerState {
  const secrets = new StudioSecretValues();
  return {
    devStore,
    secrets,
    reads: {},
    masks: { shared: true, fresh: () => fresh(secrets) },
  } as unknown as StudioServerState;
}
const view = {
  id: "run_1",
  workflowId: "echo",
  entryId: "echo",
  threadId: null,
  status: "succeeded",
  createdAt: "2026-12-26T10:00:00.000Z",
  updatedAt: "2026-12-26T10:00:01.000Z",
  startedAt: "2026-12-26T10:00:00.000Z",
  endedAt: "2026-12-26T10:00:01.000Z",
  checkpoints: [],
  steps: [{ id: "input", kind: "input", input: { text: VALUE }, output: { text: VALUE } }],
} as unknown as StudioRunView;

describe("the record of a run on a deployment that shares its masks", () => {
  it("is made with the values stored a moment ago", async () => {
    const read = await withStudioRunRecord(
      stateWith(async (secrets) => {
        secrets.add([VALUE]);
      }),
      view,
    );
    expect(read.runRecord?.title).toBe("[redacted]");
    expect(
      (
        await withStudioRunRecord(
          stateWith(async () => undefined),
          view,
        )
      ).runRecord?.title,
    ).toBe("first-line-made-up");
  });

  it("is left out when they cannot be loaded; the reply then says so", async () => {
    const failing = vi.fn(async () => {
      throw new Error("no masks");
    });
    expect(await withStudioRunRecord(stateWith(failing), view)).toBe(view);
    const rows = [{ id: "run_1" }, { id: "run_2" }] as unknown as StudioRunListItem[];
    expect(await withStudioRunRecords(stateWith(failing), rows)).toEqual(rows);
    expect(failing).toHaveBeenCalledTimes(2); // once for a list, however long it is
  });
});
