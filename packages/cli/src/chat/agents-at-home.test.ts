import { homedir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";

// The modules are loaded anew, which takes a busy computer more than the usual five seconds.
vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

const TEAM = {
  task: "Build the page",
  children: [
    { goal: "Write the page", files: ["page.html"] },
    { goal: "Write the style", files: ["page.css"] },
  ],
};
const request = { callId: "c1", toolName: "delegate_to_society", arguments: TEAM } as never;
const SCHEMA = {
  type: "object",
  properties: {
    children: {
      type: "array",
      items: { type: "object", properties: { goal: { type: "string" } } },
    },
  },
};

it("lets agents write in a project folder, and says so of a team whose parts name files", async () => {
  const { agentsWrite, schemaOfParts, theyRead } = await import("./named-parts.js");
  expect(agentsWrite(TEAM)).toBe(true);
  expect(agentsWrite({ children: [{ goal: "Look at the page" }] })).toBe(false);
  expect(theyRead()).not.toContain("home folder");
  expect(JSON.stringify(schemaOfParts(SCHEMA))).not.toContain("newFolder");
});

it("asks in the home folder for a folder of the work, and says before the yes which one it is", async () => {
  vi.resetModules();
  vi.spyOn(process, "cwd").mockReturnValue(homedir());
  const { agentsWrite, schemaOfParts, theyRead } = await import("./named-parts.js");
  const { helpersCard } = await import("./approval-orchestration.js");
  const { TeamPlaces, whatTheyDo } = await import("./team-folder.js");
  const { whyNobodyStarts } = await import("./why-nobody-starts.js");
  expect(agentsWrite(TEAM)).toBe(true);
  expect(theyRead()).toMatch(
    /one folder below it\. Name it, in `folder` one that is there .* or in `newFolder` a new one/u,
  );
  expect(JSON.stringify(schemaOfParts(SCHEMA))).toContain("newFolder");
  const place = new TeamPlaces().of({ ...TEAM, newFolder: "omega-test-of-a-new-folder" });
  if (place === undefined || "why" in place) throw new Error("no place");
  expect(helpersCard(request, true, false, whatTheyDo(place, false)).warns).toBe(
    "They write straight into ~/omega-test-of-a-new-folder, a new folder.",
  );
  expect(whyNobodyStarts({ ...TEAM, newFolder: "x" })).toBeUndefined();
  expect(whyNobodyStarts({ ...TEAM, folder: "." })).toMatch(
    /^No agent was started\. The home folder itself is none/u,
  );
});

it("asks nobody about one part that is only talk", async () => {
  const { whyNobodyStarts } = await import("./why-nobody-starts.js");
  expect(whyNobodyStarts({ task: "hello", children: [{ goal: "hello" }] })).toMatch(
    /conversational turn/u,
  );
  expect(whyNobodyStarts(TEAM)).toBeUndefined();
});
