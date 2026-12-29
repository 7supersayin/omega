/**
 * How the answer's record counts a helper whose work a machine cannot check, and helpers that a host refused to start and
 * that the lead sent again.
 */
import { describe, expect, it } from "vitest";
import { createSocietyCriterionReceipt } from "./society-criterion-receipt.js";
import {
  classifyToolMessageReceiptEvidence,
  societyAnswerQualification,
} from "./society-answer-qualification.js";
import type { JsonObject, Message, ToolResult } from "./types.js";

const FAILURE_NOTICE = "_Verification notice — derived by the Omega runtime";
const evidence = [{ toolResultId: "t1", toolName: "file_read", resultSha256: "a".repeat(64) }];

describe("the answer's record counts receipts that were not checked", () => {
  const receipt = (
    status: "verified" | "unverified",
    over: { checked?: false; attempt?: number; subtaskId?: string } = {},
  ): JsonObject =>
    createSocietyCriterionReceipt({
      status,
      societyId: "soc",
      subtaskId: over.subtaskId ?? "s1",
      assignee: "m1",
      attempt: over.attempt ?? 1,
      successCriterion: "weighed",
      artifact: "text",
      evidence,
      reason: "r",
      ...(over.checked === false ? { checked: false } : {}),
    }) as unknown as JsonObject;
  const qualify = (receipts: readonly JsonObject[]) =>
    societyAnswerQualification([
      {
        id: "c",
        name: "delegate_to_society",
        ok: true,
        content: { criterionVerificationReceipts: [...receipts] },
      } satisfies ToolResult,
    ]);
  const open = receipt("unverified", { checked: false });

  it("one short sentence with the count, and no failure notice, when nothing failed", () => {
    const record = qualify([open, receipt("verified", { subtaskId: "s2" })]);
    expect(record).toMatchObject({
      verifiedCriteria: 1,
      unverifiedCriteria: 1,
      uncheckedCriteria: 1,
      totalCriteria: 2,
    });
    expect(record?.notice).toBe(
      "_Note from Omega: 1 of 2 helper results could not be checked by a machine (1 of 2 checked), so read them before you rely on them._",
    );
  });
  it("a later attempt replaces it in both directions", () => {
    expect(qualify([open, receipt("verified", { attempt: 2 })])).toBeUndefined();
    const later = qualify([open, receipt("unverified", { attempt: 2 })]);
    expect(later).not.toHaveProperty("uncheckedCriteria");
    expect(later?.notice.startsWith(FAILURE_NOTICE)).toBe(true);
  });
  it.each([
    ["failed", [receipt("unverified"), open]],
    ["failed, other order", [open, receipt("unverified")]],
    ["failed, with a verified copy", [receipt("verified"), receipt("unverified"), open]],
  ])("two receipts of one attempt: the worse one wins (%s)", (_label, receipts) => {
    const record = qualify(receipts);
    expect(record).toMatchObject({ unverifiedCriteria: 1, totalCriteria: 1 });
    expect(record).not.toHaveProperty("uncheckedCriteria");
  });
  it("one failed check beside one that was not checked keeps the long notice, though nothing else says it failed", () => {
    const record = qualify([receipt("unverified", { subtaskId: "s2" }), open]);
    expect(record).toMatchObject({
      unverifiedCriteria: 2,
      uncheckedCriteria: 1,
      totalCriteria: 2,
      failedDelegations: 0,
    });
    expect(record?.notice.startsWith(FAILURE_NOTICE)).toBe(true);
    expect(record?.notice).toContain(
      "0 of 2 delegated member criteria were machine-verified and 2 were NOT (1 of them could not be checked)",
    );
  });
  it("a count that could not be finished keeps the long notice", () => {
    const carried = { messages: [], droppedReceiptBearing: true, unclassifiedMessages: 0 };
    const record = societyAnswerQualification(
      [{ id: "c", name: "delegate_to_society", ok: true, content: { receipts: [open] } }],
      [],
      carried,
    );
    expect(record).toMatchObject({ uncheckedCriteria: 1, enumerationTruncated: true });
    expect(record?.notice.startsWith(FAILURE_NOTICE)).toBe(true);
  });
  it("a failed receipt edited to say not checked is one more failure, not a softer one", () => {
    const record = qualify([{ ...receipt("unverified"), checked: false }]);
    expect(record).toMatchObject({ unverifiedCriteria: 1 });
    expect(record?.notice.startsWith(FAILURE_NOTICE)).toBe(true);
  });
});

describe("the answer's record reads a delegation whose helpers were refused by the second one", () => {
  const receipt = (status: "verified" | "unverified", societyId: string): JsonObject =>
    createSocietyCriterionReceipt({
      status,
      societyId,
      subtaskId: "a",
      assignee: "m1",
      attempt: 1,
      successCriterion: "written",
      artifact: "text",
      evidence,
      reason: "r",
    }) as unknown as JsonObject;
  const refused: JsonObject = {
    ok: false,
    executionSucceeded: false,
    answerConstraint: "This delegation did NOT succeed.",
    refusedMembers: {
      reason: "mutation_requires_root",
      count: 1,
      resendId: "r-1",
      onlyFailure: true,
    },
    completedMemberResults: [
      { societyId: "one", memberId: "m1", subtaskId: "a", status: "failed", refused: true },
    ],
    criterionVerificationReceipts: [receipt("unverified", "one")],
  };
  const again: JsonObject = {
    ok: true,
    resendOf: "r-1",
    criterionVerificationReceipts: [receipt("verified", "two")],
  };
  const result = (id: string, content: JsonObject, name = "delegate_to_society"): ToolResult => ({
    id,
    name,
    ok: true,
    content,
  });
  const message = (id: string, content: JsonObject, name = "delegate_to_society"): Message => ({
    role: "tool",
    name,
    toolCallId: id,
    content: JSON.stringify(content),
  });

  it("nothing stands above the answer once the second try worked, live, resumed and after a compaction", () => {
    const [first, second] = [message("c1", refused), message("c2", again)];
    expect(
      societyAnswerQualification([result("c1", refused), result("c2", again)]),
    ).toBeUndefined();
    expect(societyAnswerQualification([], [first, second])).toBeUndefined();
    const carried = { messages: [first], droppedReceiptBearing: false, unclassifiedMessages: 0 };
    expect(societyAnswerQualification([], [second], carried)).toBeUndefined();
    const bare = message("c2", { ok: true, resendOf: "r-1" });
    expect(classifyToolMessageReceiptEvidence(bare)).toBe("receipts");
  });
  it.each<[string, readonly ToolResult[]]>([
    ["it was not sent again", [result("c1", refused)]],
    ["another tool says that it was", [result("c1", refused), result("c2", again, "shell")]],
    [
      "something else failed in it",
      [
        result("c1", {
          ...refused,
          refusedMembers: { reason: "x", count: 1, resendId: "r-1", onlyFailure: false },
        }),
        result("c2", again),
      ],
    ],
    ["it names itself", [result("c1", { ...refused, resendOf: "r-1" })]],
  ])("the failure stands when %s", (_label, results) => {
    const record = societyAnswerQualification(results);
    expect(record).toMatchObject({ failedDelegations: 1 });
    expect(record?.notice.startsWith(FAILURE_NOTICE)).toBe(true);
  });
});
