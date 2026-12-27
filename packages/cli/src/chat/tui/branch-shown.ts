/**
 * branch-shown.ts: the branch in the bottom rows. A command, or the person in another terminal, can go to another one at any time, and a
 * yes to a commit is a yes to the branch that stands there. So it is read again behind each command and when a card comes up.
 */
export interface BranchShown {
  /** The name that is on the screen from the start. */
  readonly begin: (branch: string | undefined) => void;
  /** Reads it once more, and shows it when it is another one. */
  readonly look: () => Promise<void>;
}

export function createBranchShown(
  read: () => Promise<string | undefined>,
  show: (branch: string) => void,
): BranchShown {
  let shown: string | undefined;
  let looks = 0;
  return {
    begin: (branch) => void (shown = branch),
    async look() {
      const mine = (looks += 1);
      const branch = await read().catch(() => undefined);
      // An older look can end later. It has seen less.
      if (mine !== looks || branch === undefined || branch === shown) return;
      shown = branch;
      show(branch);
    },
  };
}
