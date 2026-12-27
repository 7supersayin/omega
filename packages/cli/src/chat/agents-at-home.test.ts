import { homedir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";

// The modules are loaded anew, which takes a busy computer more than the usual five seconds.
vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

const TEAM = { task: "Build the page", children: [{ goal: "Write the page", files: ["page.html"] }, { goal: "Write the style", files: ["page.css"] }] };
const request = { callId: "c1", toolName: "delegate_to_society", arguments: TEAM } as never;

it("lets agents write in a project folder, and says so of a team whose parts name files", async () => {
  const { agentsWrite, cannotWriteYet } = await import("./named-parts.js");
  expect(agentsWrite(TEAM)).toBe(true);
  expect(agentsWrite({ children: [{ goal: "Look at the page" }] })).toBe(false);
  expect(cannotWriteYet(TEAM)).toBeUndefined();
});

it("says in the home folder, before the yes, that agents only read, and starts none that is to write", async () => {
  vi.resetModules();
  vi.spyOn(process, "cwd").mockReturnValue(homedir());
  const { agentsWrite, cannotWriteYet, THEY_READ } = await import("./named-parts.js");
  const { helpersCard } = await import("./approval-orchestration.js");
  const { whyNobodyStarts } = await import("./why-nobody-starts.js");
  expect(agentsWrite(TEAM)).toBe(false);
  expect(THEY_READ).toContain("they change no files");
  expect(whyNobodyStarts(TEAM)).toBe(cannotWriteYet(TEAM));
  expect(helpersCard(request, true).because).toMatch(/in your home folder, they only read: open a project folder/u);
});

it("asks nobody about one part that is only talk", async () => {
  const { whyNobodyStarts } = await import("./why-nobody-starts.js");
  expect(whyNobodyStarts({ task: "hello", children: [{ goal: "hello" }] })).toMatch(/conversational turn/u);
  expect(whyNobodyStarts(TEAM)).toBeUndefined();
});
