import { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY_ENV } from "@omega/core";
import { describe, expect, it } from "vitest";
import { agentsInStatus, chosenRoutes } from "./agents-in-status.js";

const CHAT = new Set(["run_task_tree", "delegate_to_society"]);
const withNumber = (value: string) => ({ [OMEGA_SOCIETY_FAN_OUT_CONCURRENCY_ENV]: value });

describe("what a model reads about agents in this chat", () => {
  it.each([
    ["no number set", {}, "16, or the number that was asked for, with atOnce"],
    ["a number set", withNumber("9"), 9],
    ["a small number set", withNumber("2"), 2],
    ["an empty number is none", withNumber(" "), "16, or the number that was asked for, with atOnce"],
  ])("names no limit, the tool that has none, and its width: %s", (_, env, atOnce) => {
    expect(agentsInStatus(CHAT, {}, env)).toMatchObject({
      howMany: "no fixed limit: as many as the work has parts",
      atTheSameTime: atOnce,
      startWith: "delegate_to_society with one entry in children for each agent",
    });
  });

  it("says nothing in a chat that can start no such team", () => {
    expect(agentsInStatus(new Set(["file_read"]))).toBeUndefined();
    expect(agentsInStatus(new Set(["run_task_tree"]))).toBeUndefined();
  });

  it("does not tell a person who has set a number that a few are never the most", () => {
    const told = (maxAgents?: number) =>
      agentsInStatus(CHAT, maxAgents === undefined ? {} : { maxAgents }, {})?.tellThePerson;
    expect(told()).toContain("never that agents are off or that a few are the most");
    expect(told(5)).toContain("the next ones start as places get free");
    expect(told(5)).not.toContain("never");
  });

  it("says of the routes only what somebody chose", () => {
    const off = { societyModeOn: false, societyAutoMode: false, societyElasticMode: false };
    expect(chosenRoutes(off)).toEqual({});
    expect(chosenRoutes({})).toEqual({});
    const on = chosenRoutes({ ...off, societyModeOn: true });
    expect(on.teams).toContain("a team for questions and research that can be split");
    expect(chosenRoutes({ ...off, societyModeOn: true, maxAgents: 5 }).teams).toBe(
      `${on.teams}; at most 5 agents, set with /society-config agents`,
    );
    expect(chosenRoutes({ ...off, societyAutoMode: true }).teams).toContain("Omega decides");
    expect(chosenRoutes({ ...off, societyModeOn: true, societyElasticMode: true }).teams).toContain(
      "more agents for more parts",
    );
  });
});
