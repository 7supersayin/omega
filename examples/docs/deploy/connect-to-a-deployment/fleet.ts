import { FleetClient, FleetClientError } from "@omega/sdk";

// Ask an agent of a Console or Workspace. When the wait ends first, wait on for the same run instead of starting it again.
export async function askAgent(fleet: FleetClient, agent: string, question: string) {
  try {
    return await fleet.invoke(agent, question);
  } catch (error) {
    if (
      !(error instanceof FleetClientError) ||
      error.code !== "timeout" ||
      error.runId === undefined
    )
      throw error;
    return fleet.waitForRun(error.runId, agent);
  }
}

// Show the text while the agent writes it, then read the run: it has the answer and the status it ended with.
export async function readAnswer(
  fleet: FleetClient,
  agent: string,
  question: string,
  show: (text: string) => void,
) {
  const events = fleet.stream(agent, question);
  for await (const event of events) {
    if (event.type === "message_delta") show(event.text ?? "");
  }
  const run = await fleet.getRun(events.runId() ?? "", agent);
  return { answer: run.output, status: run.status };
}
