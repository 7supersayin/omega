import { expect, it } from "vitest";
import { withoutSecretsOnCard, withoutShownSecrets } from "./shown-secrets.js";

const value = ["mist", "over7", "harbour", "Lights9"].join(" ");

it("masks the same on the screen and in what is saved", () => {
  for (const line of [
    `DB_PASSWORD="VALUE" npm start`,
    "tool --password 'VALUE' --user ada",
    `a line\nexport API_TOKEN='VALUE'\nanother one`,
  ])
    for (const paths of ["shown", "masked"] as const) {
      expect(withoutShownSecrets(line.replace("VALUE", value), paths)).toBe(
        line.replace("VALUE", "[redacted]"),
      );
      expect(withoutShownSecrets(line.replace("VALUE", "[redacted]"), paths)).toBe(
        line.replace("VALUE", "[redacted]"),
      );
    }
});

it("leaves the command on a card", () => {
  const line = `TOKEN='VALUE' ./deploy.sh --all "my folder"`;
  expect(withoutSecretsOnCard(line.replace("VALUE", value))).toContain(
    `./deploy.sh --all "my folder"`,
  );
});
