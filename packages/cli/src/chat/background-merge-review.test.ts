/** Which finished background tasks wait for a review of their files: those that may write, whatever their role is called. */
import { expect, it } from "vitest";
import { backgroundTaskMergeReview } from "./background-merge-review.js";
import type { ChatBackgroundTask } from "./background-tasks.js";

const worktree = {
  path: "/checkout",
  branch: "omega/chat/s/bg-1",
  baseRef: "abc",
  createdAt: "2026-12-01T00:00:00.000Z",
};
const review = (task: object) =>
  backgroundTaskMergeReview({
    id: "bg-1",
    status: "done",
    worktree,
    ...task,
  } as ChatBackgroundTask);

it.each(["coder", "writer", "scribe"])("a %s that may write waits for its review", (target) => {
  const artifact = { id: "a", taskId: "bg-1", scope: "all", worktree };
  expect(review({ target, artifact })).toEqual({ mergeRequired: true, mergeReviewed: false });
  const mergeReceipts = [{ id: "merge-bg-1-1", status: "applied" }];
  expect(review({ target, artifact: { ...artifact, mergeReceipts } })).toMatchObject({
    mergeReviewed: true,
    mergeReceiptId: "merge-bg-1-1",
  });
  expect(review({ target, artifact, status: "running" })).toBeUndefined();
});

it("a task that only reads has nothing to review, also with a checkout of its own", () => {
  expect(
    review({
      target: "researcher",
      artifact: { id: "a", taskId: "bg-1", scope: "read-only", worktree },
    }),
  ).toBeUndefined();
});

it("a coder counts also without its artifact", () => {
  expect(review({ target: "coder" })).toEqual({ mergeRequired: true, mergeReviewed: false });
});
