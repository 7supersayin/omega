import { describe, expect, it } from "vitest";
import { redactSecretsInText } from "./secret-redaction.js";

// Made-up words, another secret on each call.
let count = 0;
const word = (): string =>
  `${"harbourmistlanternfieldstone".slice((count += 1) % 12, (count % 12) + 9)}${count + 40}Qx`;
const secret = (words: number): string => Array.from({ length: words }, word).join(" ");
const FORMS: Record<string, (value: string) => string> = {
  "a start command": (value) => `DB_PASSWORD="${value}" npm start`,
  "an export": (value) => `export API_TOKEN='${value}'; npm start`,
  "a tool with a user": (value) => `tool --password '${value}' --user ada`,
  "a tool with a token": (value) => `tool --token="${value}" --user ada`,
  "a line of another shell": (value) => `sh -c 'export DB_PASSWORD="${value}"; run'`,
  "a call as JSON": (value) => `{"command":"API_KEY=\\"${value}\\" run","cwd":"/a b"}`,
  "a container": (value) => `docker run -e "DB_PASSWORD=${value}" img`,
};

describe("masks of a text", () => {
  for (const [form, write] of Object.entries(FORMS))
    it(`keep what stands around them: ${form}`, () => {
      for (const words of [1, 2, 5]) {
        const value = secret(words);
        const out = redactSecretsInText(write(value));
        for (const one of value.split(" ")) expect(out).not.toContain(one);
        expect(out.replaceAll(/\[redacted[^\]]*\]/giu, "[redacted]")).toBe(write("[redacted]"));
        expect(redactSecretsInText(out)).toBe(out);
      }
    });

  it("never show more than one rule alone", () => {
    const [A, B, C] = [word(), word(), word()];
    const names = ["password", "token", "API_KEY", "client_secret"];
    const pieces = [
      ...names.map((name) => `${name}=${A}`),
      ...names.map((name) => `"${name}": "${B}"`),
      `--password ${C}`,
      `$(login --token ${C})`,
    ];
    for (const piece of pieces)
      for (const [open, close] of [
        [`"`, `"`],
        [`'`, `'`],
        [`"`, ""],
        [`\\"`, `\\"`],
      ]) {
        const alone = redactSecretsInText(piece);
        const out = redactSecretsInText(`DB_PASSWORD=${open}${piece}, x${close} run`);
        for (const one of [A, B, C])
          if (!alone.includes(one)) expect(out, `${open}${piece}`).not.toContain(one);
      }
  });

  it.each([
    'DB_PASSWORD="$OTHER" npm start',
    'DB_PASSWORD="$USER:$OTHER" npm start',
    'DB_PASSWORD="$(cat pw.txt)" npm start',
    "PWD='/Users/user/My Folder' ls",
    "DB_PASSWORD='' ls 'my folder'",
    'const password = "Enter your new password";',
    `sql = "PASSWORD='" + word + "' AND name = 'a b'"`,
    'if line.startswith("OPENAI_API_KEY="):\n    key = line.split("=", 1)[1].strip()\n    print("found it")\n',
    'const KEYS = ["OPENAI_API_KEY=", "GEMINI_API_KEY=", "PORT="];',
    'export API_TOKEN="$(cat "$HOME/.token")" && ./deploy.sh "$ENV"',
    'DATABASE_PASSWORD="${USER} ${SUFFIX}" ./run',
    'export E2B_API_KEY="<your E2B API key>"',
    'API_KEY=""  # set this to "your key" first',
  ])("leave a text as it is that needs none: %s", (text) => {
    expect(redactSecretsInText(text)).toBe(text);
  });

  it("read a long text in good time", () => {
    const value = secret(2);
    for (const piece of [
      `TOKEN="${value}" `,
      `TOKEN="a 'b `,
      `TOKEN="$(a "b") `,
      `TOKEN='$$ `,
      `"password": "${value}", `,
      "TOKEN=",
      "$",
      `"`,
    ]) {
      const text = `TOKEN="${piece.repeat(Math.ceil(100_000 / piece.length))}`;
      const began = performance.now();
      redactSecretsInText(text);
      expect(performance.now() - began, piece).toBeLessThan(5_000);
    }
  });
});
