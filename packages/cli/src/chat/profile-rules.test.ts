/** After the update a person's own rules hold in more places, and the first chat with such a profile says which, once. */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type PermissionProfile,
  projectPermissionProfilesPath,
  userPermissionProfilesPath,
} from "./permission-profiles.js";
import { reachesFurther, rulesThatHoldFurther } from "./profile-rules.js";

let root: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-profile-rules-")));
  env = { HOME: root, OMEGA_HOME: path.join(root, "home") };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const written = (file: string, daysAgo: number): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "{}");
  const at = Date.now() / 1000 - daysAgo * 86_400;
  utimesSync(file, at, at);
};
const profile = (
  tools: PermissionProfile["tools"],
  source: PermissionProfile["source"] = "user",
): PermissionProfile => ({
  name: "careful",
  description: "",
  source,
  mode: "default",
  tools: tools!,
});
const said = (one: PermissionProfile): string | undefined => rulesThatHoldFurther(one, root, env);

it.each([
  "Read(./vault/**)",
  "WebFetch(domain:example.com)",
  "web_fetch:*example.com*",
  "web_fetch",
  "file_read",
  "grep",
  "file_write:*.env",
  "Bash(git push:*",
  "Bash(ls:*)",
  "Bash",
  "Write",
  "WebSearch",
  "recall",
  "workspace_*",
  "vault/*",
  "*.env",
  "*",
  "shop_*",
  "shop_orders",
  "mcp__shop__*",
])("%s holds in more places", (rule) => {
  expect(reachesFurther(rule)).toBe(true);
});
it.each(["shell:git push*", "git*", "make", "shell", "file_write", "npm publish*"])(
  "%s holds as it did",
  (rule) => {
    expect(reachesFurther(rule)).toBe(false);
  },
);

it("says once which rules hold further, and where to change them", () => {
  written(userPermissionProfilesPath(env), 400);
  const one = profile({ deny: ["Read(./vault/**)", "shell:rm *"], ask: ["web_fetch"] });
  const line = said(one);
  expect(line).toContain('your permission profile "careful"');
  expect(line).toContain("deny Read(./vault/**), ask web_fetch.");
  expect(line).not.toContain("shell:rm");
  expect(line).toContain("permission-profiles.json");
  expect(said(one)).toBeUndefined();
  // Another rule that was there before the update, in another profile, is a line of its own.
  expect(said({ ...one, name: "other" })).toContain('"other"');
});

it("nothing for a profile written since, one without such a rule, and one that the company or Omega wrote", () => {
  const file = userPermissionProfilesPath(env);
  written(file, -1);
  expect(said(profile({ deny: ["grep"] }))).toBeUndefined();
  written(file, 400);
  expect(said(profile({ deny: ["shell:rm *"] }))).toBeUndefined();
  expect(said(profile({ deny: ["file_list"] }, "managed"))).toBeUndefined();
  expect(said(profile({ deny: ["file_list"] }, "builtin"))).toBeUndefined();
  expect(rulesThatHoldFurther(undefined, root, env)).toBeUndefined();
});

it("a project's profile is told by its own file, and signs that hide are written out", () => {
  written(projectPermissionProfilesPath(root), 400);
  const line = said(
    profile(
      { ask: ["file_read:\u202evault/*", ...Array.from({ length: 9 }, (_, at) => `Read(${at})`)] },
      "project",
    ),
  );
  expect(line).toContain("\\u202e");
  expect(line).toContain("and 4 more");
  expect(
    JSON.parse(readFileSync(path.join(root, "home", "profile-rules.json"), "utf8")).told,
  ).toHaveLength(1);
});
