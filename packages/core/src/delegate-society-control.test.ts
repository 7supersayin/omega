import { describe, expect, it } from "vitest";
import { createDelegateSocietyTool, type DelegateSocietyOptions } from "./delegate-society-tool.js";
import { createSocietyTreeControl, type SocietyTreeStreamEvent } from "./society-tree.js";
import type { ModelProvider, ToolExecutionContext } from "./types.js";

const child = (id: string) => ({
  id,
  goal: `Look at ${id}.ts`,
  role: "explore",
  independent: true,
  scope: [`src/${id}.ts`],
  successCriterion: `exactly "${id}.ts" appears in the file listing`,
});

/** Nobody asks it here: the parts are named, and `workerExecutor` does them. */
const provider: ModelProvider = {
  id: "fixture",
  supports: ["text"],
  generate: async () => ({ content: "nothing" }),
};

type Execute = NonNullable<DelegateSocietyOptions["workerExecutor"]>;

/** Three parts work at once; `act` gets the task id of each as soon as all of them work. */
async function delegate(
  act: (
    control: ReturnType<typeof createSocietyTreeControl>,
    tasks: ReadonlyMap<string, string>,
  ) => unknown,
  withControl = true,
) {
  const control = createSocietyTreeControl();
  const tasks = new Map<string, string>();
  const read: string[] = [];
  let begun = 0;
  let allBegun = (): void => {};
  const all = new Promise<void>((resolve) => (allBegun = resolve));
  const workerExecutor: Execute = async ({ subtaskId, signal, context }) => {
    if (++begun === 3) setTimeout(allBegun, 0);
    await new Promise<void>((resolve, reject) => {
      setTimeout(resolve, 80);
      signal?.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
    });
    read.push(...(context.takeSteers?.(2) ?? []).map((words) => `${subtaskId} read: ${words}`));
    return `${subtaskId}.ts was read`;
  };
  void all.then(() => act(control, tasks));
  const tool = createDelegateSocietyTool({
    workerProvider: provider,
    workerExecutor,
    maxConcurrentSubtasks: 3,
    memberWorkspaceIsolation: "read-only-lanes",
    ...(withControl ? { control } : {}),
    onSocietyEvent: ({ kind, metadata }: SocietyTreeStreamEvent) => {
      if (kind === "agent.task.delegated" && typeof metadata?.["taskId"] === "string")
        tasks.set(String(metadata["subtaskId"]), metadata["taskId"]);
    },
  });
  const result = await tool.execute(
    { task: "look at three files", children: ["one", "two", "three"].map(child) },
    { toolCallId: "call" } as unknown as ToolExecutionContext,
  );
  return { result: JSON.stringify(result), tasks, read };
}

describe("the controls of a delegated society", () => {
  it("stop one member, and the others go on to their end", async () => {
    let took: boolean | undefined;
    const { result, tasks } = await delegate((control, known) => {
      took = control.stop(known.get("two")!, "stopped by the person");
    });
    expect([...tasks.keys()].sort()).toEqual(["one", "three", "two"]);
    expect(took).toBe(true);
    expect(result).toContain("one.ts was read");
    expect(result).toContain("three.ts was read");
    expect(result).not.toContain("two.ts was read");
  });

  it("write to one member alone", async () => {
    const { read } = await delegate((control, known) =>
      control.steer(known.get("three")!, "look at the last line too"),
    );
    expect(read).toHaveLength(1);
    expect(read[0]).toMatch(/^three read: .*look at the last line too/su);
  });

  it("without a control the events name no task, as before", async () => {
    const { tasks, result } = await delegate(() => undefined, false);
    expect(tasks.size).toBe(0);
    expect(result).toContain("two.ts was read");
  });
});
