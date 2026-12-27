import { afterEach, describe, expect, it } from "vitest";
import { renderConfirmGate } from "../../approval-gate.js";
import { hidesAPart, redactForCard } from "../../card-part-hidden.js";
import { redactApprovalVisibleText } from "../../sensitive-text-redaction.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { safeTuiHandlers } from "../error-safety.js";
import { defaultTuiTheme } from "../theme.js";
import type { TuiApprovalRequest } from "../types.js";
import { ApprovalOverlay } from "./ApprovalOverlay.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

// A made-up key, put together here so that no scanner takes it for a real one.
const KEY = ["ghp", "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7"].join("_");
const PART = "A part of this line is hidden here.";
const withKey = (line: string): string => line.replaceAll(/(?<![A-Z_])KEY/gu, () => KEY);
const ADDRESS = 'curl "https://a.test/v1?token=KEY&page=2"';

describe("the text on a permission card", () => {
  it("knows when a mask has taken more than a word", () => {
    expect(hidesAPart("a;b", "a;b")).toBe(false);
    expect(hidesAPart("a;b", "[redacted]")).toBe(true);
    expect(hidesAPart("a; b", "[redacted] b")).toBe(false);
    expect(hidesAPart("const a = b();", "const a=[redacted]")).toBe(false);
    expect(hidesAPart('a="<your key>"', 'a=[redacted] key>"')).toBe(false);
  });

  it("has no such sentence on everyday lines, and masks as before", () => {
    for (const line of [
      "TOKEN=KEY npm publish",
      "export NPM_TOKEN=KEY && npm publish",
      'curl -H "x-api-key: KEY" https://a.test && echo done',
      "git push; TOKEN=KEY npm start",
      'TOKEN=KEY; curl -H "Authorization: Bearer $TOKEN" https://a.test',
      "TOKEN=KEY; echo $TOKEN | docker login --password-stdin",
      "PGPASSWORD=KEY psql -h db -c 'select 1'",
      "git clone https://me:KEY@a.test/b.git && cd b",
      "DB_PASSWORD='KEY' npm start",
      "export TOKEN=KEY; docker run -e TOKEN app",
      "TOKEN=KEY; docker build --build-arg NPM_TOKEN=$TOKEN .",
      "TOKEN=KEY; kubectl create secret generic a --from-literal=password=$TOKEN",
      "TOKEN=KEY; NODE_AUTH_TOKEN=$TOKEN npm publish > publish.log",
      '$env:API_KEY="KEY"; npm start',
      "echo a;echo b",
    ]) {
      const card = redactForCard(withKey(line));
      expect(card.text, line).toBe(redactApprovalVisibleText(withKey(line)));
      expect(card.text, line).not.toContain(KEY.slice(4));
      expect(card.hidesPart, line).toBe(false);
    }
    expect(redactForCard(withKey(ADDRESS)).text).toBe(redactApprovalVisibleText(withKey(ADDRESS)));
    // The text of an edit is only written.
    expect(redactForCard("interface A { token: string|undefined }", false).hidesPart).toBe(false);
  });

  it("leaves the words about a value that is not shown", () => {
    const words = "title: Plan\npassword is not shown, it can be a secret (14 characters)";
    expect(redactForCard(words)).toEqual({ text: words, maskedSpans: 0, hidesPart: false });
  });

  it("reads a long line in good time", () => {
    for (const piece of [
      `TOKEN=${KEY} `,
      "'",
      '"',
      "a b ",
      "\\",
      "#",
      "(",
      "{",
      "{a,",
      "$",
      "a$b",
      "=",
      "TOKEN=[redacted] ",
    ]) {
      const line = piece.repeat(Math.ceil(100_000 / piece.length));
      const began = performance.now();
      redactForCard(`TOKEN=${KEY} ${line}`);
      expect(performance.now() - began, piece).toBeLessThan(10_000);
    }
  });

  const request = (command: string): TuiApprovalRequest =>
    ({
      id: "card-text",
      command,
      risk: "low",
      kind: "command",
      allowedDecisions: ["once", "deny"],
    }) as TuiApprovalRequest;
  const frameOf = (asked: TuiApprovalRequest): string =>
    (
      render(
        <ApprovalOverlay
          theme={defaultTuiTheme}
          request={asked}
          onDecide={() => {}}
          columns={120}
          rows={30}
        />,
      ).lastFrame() ?? ""
    )
      // eslint-disable-next-line no-control-regex
      .replaceAll(/\u001b\[[0-9;]*m/gu, "")
      .replaceAll(/\s+/gu, " ");
  /** A request as it reaches the card, masked once before. */
  const onItsWay = (asked: TuiApprovalRequest): TuiApprovalRequest => {
    let arrived = asked;
    const nothing = (): void => {};
    const handlers = {
      onMessage: nothing,
      onStreamDelta: nothing,
      onStreamEnd: nothing,
      onTool: nothing,
      onThinking: nothing,
      onStatus: nothing,
      onModelOptions: nothing,
      onExit: nothing,
    };
    safeTuiHandlers({
      ...handlers,
      onApproval: (safe) => {
        arrived = safe;
      },
    }).onApproval(asked);
    return arrived;
  };

  it("asks about an edit as about any other", () => {
    const edit = {
      ...request("write types.ts"),
      kind: "file_edit",
      detail: "+export interface A { token: string|undefined; password?:string|null }",
    } as TuiApprovalRequest;
    for (const asked of [edit, onItsWay(edit)]) expect(frameOf(asked)).not.toContain(PART);
    expect(
      renderConfirmGate({ ...edit, risk: "high" } as unknown as Parameters<
        typeof renderConfirmGate
      >[0]),
    ).not.toContain(PART);
  });

  it("says in the full screen and in the line when more than a key is hidden", () => {
    const [plain, address] = [withKey("TOKEN=KEY npm publish"), withKey(ADDRESS)];
    for (const way of [(asked: TuiApprovalRequest) => asked, onItsWay]) {
      expect(frameOf(way(request(plain)))).toContain("1 secret is hidden here.");
      expect(frameOf(way(request(plain)))).not.toContain(PART);
      expect(frameOf(way(request(address)))).not.toContain(KEY.slice(4));
      expect(frameOf(way(request(address)))).toContain(PART);
      expect(frameOf(way(request(address)))).toContain("❯ No");
    }

    const card = (command: string): string =>
      renderConfirmGate({ command, risk: "low", kind: "command" } as unknown as Parameters<
        typeof renderConfirmGate
      >[0]);
    expect(card(plain)).toContain("Display masked: 1 span redacted in view");
    expect(card(address)).toContain(PART);
  });
});
