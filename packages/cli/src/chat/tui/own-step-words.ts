/** What Omega does itself, in words. None of them is the name of a tool, and an unknown step says nothing. */
const OWN_STEPS: readonly (readonly [RegExp, string])[] = [
  [/^(?:plan|run|dispatch)_task_tree/u, "Planning the work"],
  [/^(?:drive|advance|continue)_task_tree/u, "Going on with the plan"],
  [/^(?:inspect_task_tree|task_tree_receipts)/u, "Checking the plan"],
  [
    /^(?:(?:start|continue)_background_task|inspect_background_tasks|request_background_merge)/u,
    "Handling background work",
  ],
  [/^tool_search|_status$/u, "Looking something up"],
];

export const PLANNING = "Planning the work";

export function ownStepWords(tool: string): string | undefined {
  return OWN_STEPS.find(([names]) => names.test(tool))?.[1];
}
