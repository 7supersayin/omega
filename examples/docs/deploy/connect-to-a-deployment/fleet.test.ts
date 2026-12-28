// The connect page's Console and Workspace example against a small stand-in that answers as that server does: a run is
// read as `{ agent, run, messages, receipts }`, live text has no event id and may lack the end of a message or a whole
// one, `message_complete` holds the whole message, and a `done` event closes the events.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { FleetClient } from "@omega/sdk";
import { askAgent, readAnswer } from "./fleet.ts";

test("askAgent waits on for the same run, and readAnswer shows the text once over a lost connection and returns the answer", {
  timeout: 30_000,
}, async () => {
  const messages = ["I check the order.", "It ships today."].map((text, index) => ({
    id: `m${index}`,
    conversationId: "conv_1",
    role: "agent",
    text,
  }));
  const requests: string[] = [];
  let startedAt = 0;
  let connections = 0;
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.method === "POST") startedAt = Date.now();
    const over = connections > 1 || Date.now() - startedAt > 1_200;
    const run = { id: "conv_1", status: over ? "done" : "active" };
    if (!req.url?.endsWith("/events")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ agent: { name: "support" }, run, messages, receipts: [] }));
      return;
    }
    const send = (type: string, data: Record<string, unknown>, id?: number): void => {
      res.write(
        `${id === undefined ? "" : `id: ${id}\n`}event: ${type}\ndata: ${JSON.stringify({ type, conversationId: "conv_1", ...data })}\n\n`,
      );
    };
    connections += 1;
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (connections === 1) {
      send("status", { status: "active" }, 1);
      send("message_delta", { messageId: "live", role: "agent", delta: "I check" });
    } else {
      send("message_delta", { messageId: "live", role: "agent", delta: "I check the" });
      send("message_complete", { message: messages[0] }, 2);
      send("message_complete", { message: messages[1] }, 3);
      send("status", { status: "done" }, 4);
      send("done", {}, 5);
    }
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const impatient = new FleetClient({ url, timeoutMs: 1_000 });
    const run = await askAgent(impatient, "support", "Where is order 7?");
    assert.deepEqual([run.status, run.output], ["done", "It ships today."]);
    assert.equal(requests.filter((request) => request.startsWith("POST")).length, 1);
    const shown: string[] = [];
    const fleet = new FleetClient({ url });
    const answer = await readAnswer(fleet, "support", "Where is order 7?", (text) => {
      shown.push(text);
    });
    assert.deepEqual(shown, ["I check", " the", " order.", "It ships today."]);
    assert.deepEqual(answer, { answer: "It ships today.", status: "done" });
    assert.equal(connections, 2);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
