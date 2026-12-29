// A person's own key file for Vertex AI is used wherever its tokens come from, and one line says where from, once.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { resolveChatBackend } from "./backend-resolution.js";

let home = "";
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-token-line-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** What the chat says when it takes this key file. */
async function said(tokenUri: string | undefined): Promise<readonly string[]> {
  const file = path.join(home, "key.json");
  const key = { client_email: "robot@shop.iam.test", private_key: "made up", project_id: "shop" };
  writeFileSync(file, JSON.stringify({ ...key, token_uri: tokenUri }));
  const env = { HOME: home, OMEGA_HOME: home, GOOGLE_APPLICATION_CREDENTIALS: file };
  const lines: string[] = [];
  const onNotice = (line: string): void => void lines.push(line);
  const found = await resolveChatBackend({ env }, ["--backend", "vertex"], { onNotice });
  expect(found).toMatchObject({ ok: true, model: "gemini-3.5-flash" });
  return lines;
}

it("says where the tokens of a key file come from, once for each token service", async () => {
  const line = (host: string) => [`The Vertex AI key file gets its tokens from ${host}.`];
  expect(await said("https://tokens.example.test/token")).toEqual(line("tokens.example.test"));
  expect(await said("https://tokens.example.test/token")).toEqual([]);
  expect(await said("http://tokens.shop.internal:8080/a")).toEqual(
    line("http://tokens.shop.internal:8080"),
  );
  expect(await said("https://oauth2.googleapis.com/token")).toEqual([]);
  expect(await said(undefined)).toEqual([]);
});
