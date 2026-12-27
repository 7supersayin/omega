import { describe, expect, it } from "vitest";
import { redactSecretsInText } from "./secret-redaction.js";

// Made-up keys, put together here so that no scanner takes them for real ones.
const BODY = "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7bC9dE2fG";
const KEYS = {
  vercel: ["vca", BODY.slice(0, 40)].join("_"),
  cloudflare: ["cfat", BODY.slice(0, 42)].join("_"),
  gitlab: ["glpat", BODY.slice(0, 27)].join("-"),
  github: ["ghp", BODY.slice(0, 36)].join("_"),
  aws: ["AK", "IA", "QWER7TYU2IOP4ASD"].join(""),
  stripe: ["sk", "live", BODY.slice(0, 24)].join("_"),
};
const FORMS: Record<string, (value: string) => string> = {
  "in double quotes": (value) => `DB_PASSWORD="${value}" npm start`,
  "in single quotes": (value) => `export API_KEY='${value}'`,
  "in JSON": (value) => `{"client_secret": "${value}", "region": "eu"}`,
  "in JSON inside a text": (value) => `{"cmd":"API_KEY=\\"${value}\\" run"}`,
  "in YAML": (value) => `password: ${value}`,
  "in YAML, on the next line": (value) => `password:\n  ${value}\n`,
  "behind a numbered name": (value) => `TOKEN_2 = ${value}`,
  "in backticks": (value) => `the header \`x-api-key: \` is \`token=${value}\``,
  "behind an option": (value) => `tool --api-key ${value} --verbose`,
  "behind an option with =": (value) => `tool --token="${value}" --verbose`,
};

describe("a value behind a secret's name", () => {
  for (const [form, write] of Object.entries(FORMS))
    for (const [kind, key] of Object.entries(KEYS))
      it(`goes whole ${form}, with a key of ${kind} in it`, () => {
        const out = redactSecretsInText(write(`${key}:Rest9xyz`));
        expect(out).not.toContain("Rest9");
        expect(out).not.toContain(key.slice(8, 16));
      });

  it("keeps what stands around it", () => {
    const { vercel, gitlab } = KEYS;
    expect(redactSecretsInText(`DB_PASSWORD="${vercel}:Rest9xyz" npm start`)).toBe(
      'DB_PASSWORD="[redacted]" npm start',
    );
    expect(redactSecretsInText(`{"token": "${vercel}:Rest9xyz", "region": "eu"}`)).toBe(
      '{"token": "[redacted]", "region": "eu"}',
    );
    expect(redactSecretsInText(`https://a.test/x?token=${vercel}&page=2`)).toBe(
      "https://a.test/x?token=[redacted]&page=2",
    );
    expect(
      redactSecretsInText(`https://a.test/x?token=${vercel}&x-api-key: ${vercel}:Rest9xyz`),
    ).toBe("https://a.test/x?token=[redacted]&x-api-key: [redacted]");
    expect(redactSecretsInText(`TOKEN=${vercel}&ls -la`)).toBe("TOKEN=[redacted]&ls -la");
    expect(redactSecretsInText(`tool --token ${gitlab}&ls -la`)).toBe(
      "tool --token [redacted]&ls -la",
    );
    expect(redactSecretsInText(`TOKEN="${vercel}$(ls -la)"`)).toBe('TOKEN="[redacted]$(ls -la)"');
    expect(redactSecretsInText(`Here is the token ${vercel}. Use it.`)).toBe(
      "Here is the token [redacted]. Use it.",
    );
  });

  it("leaves a line as it was that holds only marks, stand-ins, places or addresses", () => {
    for (const line of [
      'API_KEY="[redacted]" npm start',
      'token_url: "https://[redacted]@a.test/token"',
      'headers: ["Token token=[redacted]", "Basic [redacted]"]',
      'const SECRET = "api_key=[redacted]";',
      "credential:audit-token=[redacted] (authorization)",
      'export API_KEY="${API_KEY=[redacted] API_KEY}"',
      "https://a.test/v1?client_secret=[redacted]&b=2&x-api-key: [redacted]",
      "the secret id:[redacted] is there",
      "grep token src/[redacted]/a.js",
      "npm run token deploy#[redacted]",
      "passwd [redacted]@host:/srv",
      "rm -rf token $HOME/Documents/$[redacted]",
      "tool --token $HOME/keys/[redacted]",
      "password: ~/keys/[redacted]",
      'const token = "https://[redacted]@a.test/v1";',
      'credential_file: "/srv/[redacted]/token.json"',
      "AWS4-HMAC-SHA256 Credential=[redacted]/20261227/us-east-1/s3/aws4_request",
      "tool --token $TOKEN --page 2",
      "max_tokens: 1200",
    ])
      expect(redactSecretsInText(line), line).toBe(line);
  });

  it("reads a long text in good time", () => {
    const mark = "[redacted]";
    for (const piece of [
      `token${mark}x `,
      "a-token-",
      `password: ${mark}:`,
      `--token ${mark}`,
      '"token" ',
      "token token ",
      `token=${KEYS.vercel}:x `,
      mark,
    ]) {
      const text = piece.repeat(Math.ceil(400_000 / piece.length));
      const began = performance.now();
      redactSecretsInText(text);
      expect(performance.now() - began, piece).toBeLessThan(10_000);
    }
  });
});
