/**
 * What is kept of the output of a command that runs, for the moment when the chat goes on beside it: its newest whole lines. A
 * secret is only known by its beginning, so nothing is kept of a line or of a private key whose beginning is gone.
 */
import { regExpExec } from "../../own-fields.js";
import { redactApprovalVisibleText } from "../sensitive-text-redaction.js";

const KEPT_CHARS = 4_000;
const LINE_END = /[\r\n]/u;
const WEB_ADDRESS = /\bhttps?:\/\/[^\s"'<>]+/u;
const KEY_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/u;
const KEY_END = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/u;
/** Stands in both marks. */
const KEY_MARK = "PRIVATE KEY";
const MARK_CHARS = 80;
/** The longest key is shorter. A line that only names the beginning of one does not hide everything behind it. */
const MOST_KEY_CHARS = 32_000;

export class KeptOutput {
  /** Whole lines without private keys, each with its end. */
  private lines = "";
  /** The line that is still being printed; of one that is too long only the last characters, for a mark in there. */
  private rest = "";
  private isTooLong = false;
  /** So many characters of a private key have come, and its end has not. */
  private keyChars: number | undefined;
  private masked: string | undefined;
  /** The first whole line with a web address. */
  private address: string | undefined;
  /** Very much that came at once and holds nothing to look for. Only its end can be shown, so it waits until somebody looks. */
  private flood: string | undefined;

  /** True when there is something to show for the first time, or an address. */
  add(text: string): boolean {
    if (this.lines !== "" && this.isPlain((this.flood ?? this.rest).slice(-MARK_CHARS) + text)) {
      this.flood = text;
      this.masked = undefined;
      return false;
    }
    this.settle();
    return this.take(text);
  }

  private settle(): void {
    const { flood } = this;
    this.flood = undefined;
    if (flood !== undefined) this.take(flood);
  }

  private take(text: string): boolean {
    const had = this.hasText();
    const hadAddress = this.address !== undefined;
    const newest = this.newestOf(this.rest + text);
    const pieces = newest.split(LINE_END);
    this.rest = pieces.pop()!;
    // Much can come at once, in very short lines: they are looked at one by one only where there is something to find.
    const canHoldKey = this.keyChars !== undefined || newest.includes(KEY_MARK);
    const whole = canHoldKey ? pieces.map((piece) => this.withoutKey(piece)) : pieces;
    if (pieces.length > 0) {
      if (this.isTooLong) whole[0] = "";
      this.isTooLong = false;
    }
    const lines = whole.filter((line) => line.trim() !== "");
    if (this.address === undefined && newest.includes("://"))
      this.address = lines.find((line) => regExpExec(WEB_ADDRESS, line) !== null)?.trim();
    if (lines.length > 0) this.keep(lines);
    if (this.rest.length > KEPT_CHARS) this.dropRest();
    return (!had && this.hasText()) || (!hadAddress && this.address !== undefined);
  }

  /** The line that says most of the command: where it can be reached, else what it printed last. */
  newest(): string | undefined {
    this.settle();
    if (this.address !== undefined) return redactApprovalVisibleText(this.address);
    return this.shown().at(-1)?.trim();
  }

  /** The lines that are whole. One that is still being printed stands there only when it is the first. */
  shown(): readonly string[] {
    this.settle();
    this.masked ??= redactApprovalVisibleText(this.lines === "" ? this.restToShow() : this.lines);
    return this.masked
      .split(LINE_END)
      .map((line) => line.trimEnd())
      .filter((line) => line !== "");
  }

  private hasText(): boolean {
    return this.lines !== "" || this.restToShow().trim() !== "";
  }

  private restToShow(): string {
    const isHidden =
      this.isTooLong || this.keyChars !== undefined || regExpExec(KEY_BEGIN, this.rest) !== null;
    return isHidden ? "" : this.rest;
  }

  private keep(lines: readonly string[]): void {
    const all = `${this.lines}${lines.join("\n")}\n`;
    const cut = all.slice(-KEPT_CHARS);
    this.lines = all.length > KEPT_CHARS ? cut.slice(cut.indexOf("\n") + 1) : all;
    this.masked = undefined;
  }

  /** Of very much at once only the end is looked at line by line, unless a key can stand in there or the address has not come. */
  private newestOf(all: string): string {
    this.masked = undefined;
    if (!this.isPlain(all)) return all;
    const end = all.slice(-2 * KEPT_CHARS);
    const from = end.search(LINE_END);
    if (from < 0) return all;
    this.isTooLong = false;
    return end.slice(from + 1);
  }

  private isPlain(all: string): boolean {
    return (
      all.length > 4 * KEPT_CHARS &&
      this.keyChars === undefined &&
      !all.includes(KEY_MARK) &&
      (this.address !== undefined || !all.includes("://"))
    );
  }

  private dropRest(): void {
    this.withoutKey(this.rest);
    this.isTooLong = true;
    this.rest = this.rest.slice(-MARK_CHARS);
    this.masked = undefined;
  }

  /** `line` without what belongs to a private key, also one of many lines. */
  private withoutKey(line: string): string {
    let left = "";
    let to = line;
    for (;;) {
      const mark = regExpExec(this.keyChars === undefined ? KEY_BEGIN : KEY_END, to);
      if (this.keyChars === undefined) left += mark === null ? to : to.slice(0, mark.index);
      if (mark === null) break;
      if (this.keyChars === undefined) left += "[redacted private key]";
      this.keyChars = this.keyChars === undefined ? 0 : undefined;
      to = to.slice(mark.index + mark[0].length);
    }
    if (this.keyChars !== undefined) {
      this.keyChars += to.length;
      if (this.keyChars > MOST_KEY_CHARS) this.keyChars = undefined;
    }
    return left;
  }
}
