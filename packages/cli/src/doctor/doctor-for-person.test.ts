import { describe, expect, it } from "vitest";
import type { ChatCommandIo } from "../chat/types.js";
import type { DoctorCheckResult } from "./checks.js";
import { doctorForPerson } from "./doctor-for-person.js";

const io: ChatCommandIo = {
  color: false,
  stdout: { write: () => true, isTTY: false, columns: 100 },
};
const node: DoctorCheckResult = {
  id: "node",
  group: "core",
  label: "Node.js",
  status: "ok",
  measured: "Node v22.24.0",
  expected: "",
};
const updates: DoctorCheckResult = {
  id: "update-cache",
  group: "core",
  label: "update cache",
  status: "ok",
  measured: "none yet",
  expected: "",
};
const noModel: DoctorCheckResult = {
  id: "credentials",
  group: "model",
  label: "AI connection",
  status: "warn",
  measured: "none connected",
  expected: "one",
  fixCommand: "omega login",
};
const model: DoctorCheckResult = {
  ...noModel,
  status: "ok",
  measured: "key found: openai, not checked",
};
const said = (
  results: readonly DoctorCheckResult[],
  more: Partial<Parameters<typeof doctorForPerson>[0]> = {},
): string =>
  doctorForPerson({
    io,
    results,
    repaired: undefined,
    foundLogin: undefined,
    wasOnline: false,
    ...more,
  });

describe("omega doctor at a terminal", () => {
  it("says first what is to do, with the command that helps, and in one row what is fine", () => {
    expect(said([node, updates, noModel])).toBe(
      "◆ 1 thing to do\n" +
        "    Model   No model is connected   omega login\n" +
        "\n" +
        "  Fine: Node v22.24.0 · Updates\n" +
        "  Every check: omega doctor --verbose\n\n",
    );
  });

  it("does not say that everything works before a key was tried", () => {
    expect(said([node, model])).toContain(
      "◆ Nothing is broken. Your account was not tested yet.\n",
    );
    expect(said([node, model])).toContain("Test your key: omega doctor --online");
    // A sign-in cannot be tested that way, so it is not called working, and the same command is not named again.
    const signedIn = said([node, model], { wasOnline: true });
    expect(signedIn).toContain("◆ Nothing is broken. Your account was not tested yet.\n");
    expect(signedIn).not.toContain("--online");
    expect(said([node, { ...model, measured: "openai answers" }], { wasOnline: true })).toContain(
      "◆ Everything works.\n",
    );
  });

  it("puts what is broken before what is to do and what one may want", () => {
    const broken: DoctorCheckResult = {
      id: "user-config",
      group: "project",
      label: "user config",
      status: "fail",
      measured: "not valid JSON",
      expected: "a JSON object",
    };
    const browser: DoctorCheckResult = {
      id: "browser",
      group: "project",
      label: "browser tools",
      status: "warn",
      measured: "no Chrome",
      expected: "",
      fixCommand: "npx playwright install chromium",
    };
    const text = said([node, noModel, broken, browser]);
    const at = [
      "1 thing is broken",
      "not valid JSON. It should be: a JSON object",
      "To do",
      "No model is connected",
      "You may want",
      "Omega cannot look at web pages yet",
      "Fine:",
    ].map((words) => text.indexOf(words));
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((left, right) => left - right)).toEqual(at);
  });

  it("does not call a browser fine that is not there", () => {
    const text = said([
      node,
      model,
      {
        id: "browser",
        group: "core",
        label: "browser tools",
        status: "ok",
        measured: "not ready: no Chromium here. Run npx -y playwright@1.65.1 install chromium",
        expected: "",
      },
    ]);
    expect(text).toContain(
      "  You may want\n    Web pages   Omega cannot look at web pages yet   npx -y playwright@1.65.1 install chromium\n",
    );
    expect(text).toContain("Fine: Node v22.24.0 · Model\n");
  });

  it("tells what --fix did, and what is left for the person", () => {
    expect(
      said([node, model], {
        repaired: [{ ok: true, said: "new chats start with openai/gpt-6 again" }],
      }),
    ).toContain("◆ Fixed: new chats start with openai/gpt-6 again\n");
    expect(said([node, noModel], { repaired: [] })).toContain(
      "◆ Nothing here that Omega can fix. 1 thing is for you:\n",
    );
  });
});
