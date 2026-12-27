import { describe, expect, it } from "vitest";
import { withoutSecretsInText } from "./shown-secrets.js";
import { toToolCallRecord } from "./stream-records.js";

// Made-up keys, put together here so that no scanner takes them for real ones.
const KEY = ["ghp", "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7"].join("_");
const LINES = [
  'TOKEN="KEY;touch h.txt" sh -c "$TOKEN"',
  "npm run token deploy#KEY",
  "TOKEN=KEY;npm test",
];
const around = (shown: string): string => shown.replaceAll(/\[redacted[^\]]*\]/giu, "KEY");

describe("the command of a step, with a hidden key in the line", () => {
  for (const line of LINES)
    it(`shows all the rest of: ${line}`, () => {
      const command = line.replaceAll(/(?<!\$)KEY/gu, KEY);
      expect(around(withoutSecretsInText(command, true))).toBe(line);

      const { arguments: kept } = toToolCallRecord({
        id: "1",
        name: "shell",
        arguments: { command },
      } as Parameters<typeof toToolCallRecord>[0]);
      expect(around(String((kept as { command?: unknown }).command))).toBe(line);
    });
});
