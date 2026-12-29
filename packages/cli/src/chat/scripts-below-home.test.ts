import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { farActOfScripts } from "./far-scripts.js";

let home = "";
beforeAll(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-home-script-")));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const shop = path.join(home, "work", "shop");
  mkdirSync(shop, { recursive: true });
  writeFileSync(path.join(shop, "rel.sh"), "npm publish\n");
  writeFileSync(path.join(shop, "own.sh"), "node own.js\n");
  writeFileSync(path.join(shop, "up.sh"), "cd ~/work/shop\nsh rel.sh\n");
  writeFileSync(
    path.join(shop, "package.json"),
    JSON.stringify({ scripts: { out: "npm publish", test: "node own.js" } }),
  );
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const FORMS = ["~", '"$HOME"', "$HOME", '"${HOME}"'];
it.each(FORMS)("a script below the home folder is read, named with %s", (named) => {
  const shop = named.endsWith('"') ? `${named.slice(0, -1)}/work/shop"` : `${named}/work/shop`;
  const file = (name: string): string =>
    named.endsWith('"') ? `${shop.slice(0, -1)}/${name}"` : `${shop}/${name}`;
  for (const cwd of [home, path.join(home, "work")]) {
    for (const line of [
      `cd ${shop} && npm run out`,
      `cd ${shop}; sh rel.sh`,
      `cd ${shop} && ./rel.sh`,
      `sh ${file("rel.sh")}`,
      file("rel.sh"),
      `npm --prefix ${shop} run out`,
    ])
      expect(farActOfScripts(line, cwd), line).toContain("npm publish");
    for (const line of [`cd ${shop} && npm test`, `sh ${file("own.sh")}`, `cd ${shop} && ls`])
      expect(farActOfScripts(line, cwd), line).toBeUndefined();
  }
});

it("also in a script", () => {
  expect(farActOfScripts("sh work/shop/up.sh", home)).toContain("npm publish");
});

it("a name that only begins like it is another file", () => {
  for (const line of ["sh ~another/work/shop/rel.sh", "sh work/shop~/rel.sh", "sh $HOMES/rel.sh"])
    expect(farActOfScripts(line, home), line).toBeUndefined();
});
