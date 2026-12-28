import { describe, expect, it } from "vitest";
import { withoutSecretsOnCard } from "./shown-secrets.js";

// Names of the form of a key, put together here: as a variable that is not set, each of them is nothing.
const KEYS = [
  ["ghp", "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7"].join("_"),
  ["AK", "IA", "QWER7TYU2IOP4ASD"].join(""),
  ["vca", "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7bC9d"].join("_"),
];

describe("a card for a yes, with a hidden key in the line", () => {
  // KEY stands for the key, and what the person has to read is everything around it.
  for (const line of [
    "rm -rf token $HOME/Documents/$KEY",
    "rm -rf token ~/Documents/$KEY",
    "rm -rf secret /srv/data/$KEY",
    "rm -rf secret ../other/$KEY",
    "tar -czf secret $HOME/.ssh/$KEY",
    "passwd KEY$PROGRAM",
    "passwd KEY@host:/x",
    "passwd KEY/dir",
    "grep token src/KEY/a.js",
    "ls secret build/KEY",
    "npm run token deploy#KEY",
    "git push KEY@a.test:a.git",
  ])
    it(`shows all the rest of: ${line}`, () => {
      for (const key of KEYS) {
        const shown = withoutSecretsOnCard(line.replaceAll("KEY", key));
        expect(shown).not.toContain(key.slice(8));
        expect(shown.replaceAll(/\[redacted[a-z-]*\]/gu, "KEY")).toBe(line);
      }
    });
});
