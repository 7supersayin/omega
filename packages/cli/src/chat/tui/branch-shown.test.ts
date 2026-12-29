import { expect, it } from "vitest";
import { createBranchShown } from "./branch-shown.js";

it("shows only another name, and an older look that ends late says nothing", async () => {
  const shown: string[] = [];
  const ends: ((name: string | undefined) => void)[] = [];
  const branches = createBranchShown(
    () => new Promise((resolve) => ends.push(resolve)),
    (name) => shown.push(name),
  );
  branches.begin("main");
  const looks = [branches.look(), branches.look()];
  ends[1]!("next");
  ends[0]!("old");
  await Promise.all(looks);
  for (const name of ["next", undefined]) {
    const look = branches.look();
    ends.at(-1)!(name);
    await look;
  }
  expect(shown).toEqual(["next"]);
});
