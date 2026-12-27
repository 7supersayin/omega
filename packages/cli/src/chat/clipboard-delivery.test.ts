import { describe, expect, it, vi } from "vitest";
import {
  clipboardDeliveryLanded,
  CLIPBOARD_WRITE_TIMEOUT_MS,
  deliverClipboardText,
  describeClipboardDelivery,
  isSshSession
} from "./clipboard-delivery.js";
import { handleCopyCommand } from "./copy-surface.js";

const okSpawn = (() => ({ status: 0, error: undefined })) as never;
const failSpawn = (() => ({ status: 1, error: new Error("no bridge") })) as never;

function capture(): { readonly io: { stdout: { write(v: string): boolean }; isTty: boolean }; readonly text: () => string } {
  const chunks: string[] = [];
  return {
    io: { stdout: { write(v: string): boolean { chunks.push(v); return true; } }, isTty: true },
    text: () => chunks.join("")
  };
}

describe("shared clipboard probe (OMEGA-QA-043)", () => {
  it("reports the OS bridge when one accepts the text", () => {
    expect(deliverClipboardText("hi", { spawn: okSpawn, platform: "darwin", env: {} })).toBe("clipboard");
  });

  it("falls back to OSC-52 when no bridge accepts it, and says so", () => {
    const escapes: string[] = [];
    const delivery = deliverClipboardText("hi", {
      spawn: failSpawn,
      platform: "linux",
      env: {},
      writeEscape: (s) => { escapes.push(s); }
    });
    expect(delivery).toBe("osc52");
    expect(escapes).toHaveLength(1);
    expect(describeClipboardDelivery("osc52")).toContain("OSC-52");
  });

  it("in tmux gives the text to tmux and sends the packed escape too: each works where the other does not", () => {
    const calls: Array<{ readonly cmd: string; readonly args: readonly string[]; readonly input?: string }> = [];
    const escapes: string[] = [];
    const copy = (tmuxKnows: boolean): string =>
      deliverClipboardText("größer", {
        spawn: ((cmd: string, args: readonly string[], options: { readonly input?: string }) => {
          calls.push({ cmd, args, ...(options.input !== undefined ? { input: options.input } : {}) });
          return cmd === "tmux" && tmuxKnows ? { status: 0 } : { status: 1 };
        }) as never,
        platform: "linux",
        env: { TMUX: "/tmp/tmux-1000/default,1,0", SSH_CONNECTION: "a b" },
        writeEscape: (sequence) => { escapes.push(sequence); },
      });
    expect(copy(true)).toBe("osc52");
    expect(calls).toEqual([{ cmd: "tmux", args: ["load-buffer", "-w", "-"], input: "größer" }]);
    // A tmux before 3.2, or none that answers: the escape alone.
    expect(copy(false)).toBe("osc52");
    const packed = `\u001bPtmux;\u001b\u001b]52;c;${Buffer.from("größer").toString("base64")}\u0007\u001b\\`;
    expect(escapes).toEqual([packed, packed]);
  });

  it("over SSH without tmux sends the plain escape, letter for letter", () => {
    const escapes: string[] = [];
    const text = "npm i \\\n  --save-dev 'größer 👍'\t\n";
    expect(deliverClipboardText(text, { spawn: failSpawn, platform: "linux", env: { SSH_TTY: "/dev/pts/2" }, writeEscape: (s) => { escapes.push(s); } })).toBe("osc52");
    // eslint-disable-next-line no-control-regex
    const sent = /^\u001b\]52;c;([A-Za-z0-9+/=]+)\u0007$/u.exec(escapes.join(""))?.[1];
    expect(Buffer.from(sent ?? "", "base64").toString("utf8")).toBe(text);
  });

  it("for the terminal only: asks tmux, and no program that has the clipboard of this computer", () => {
    const asked: string[] = [];
    const spawn = ((cmd: string) => { asked.push(cmd); return { status: 0 }; }) as never;
    const copy = (env: NodeJS.ProcessEnv): string => deliverClipboardText("hi", { spawn, platform: "darwin", env, terminalOnly: true, writeEscape: () => {} });
    expect([copy({}), copy({ TMUX: "/tmp/tmux" })]).toEqual(["osc52", "osc52"]);
    expect(asked).toEqual(["tmux"]);
  });

  it("bounds bridge processes and does not inherit xclip/xsel output pipes", () => {
    const calls: Array<{ readonly cmd: string; readonly options: { readonly input?: string; readonly stdio?: readonly string[]; readonly timeout?: number } }> = [];
    const spawn = ((cmd: string, _args: readonly string[], options: { readonly input?: string; readonly stdio?: readonly string[]; readonly timeout?: number }) => {
      calls.push({ cmd, options });
      return cmd === "xclip"
        ? { status: 0, error: undefined }
        : { status: 1, error: new Error("no bridge") };
    }) as never;

    expect(deliverClipboardText("hi", { spawn, platform: "linux", env: {} })).toBe("clipboard");
    expect(calls.map(({ cmd }) => cmd)).toEqual(["wl-copy", "xclip"]);
    for (const { options } of calls) {
      expect(options).toMatchObject({
        input: "hi",
        stdio: ["pipe", "ignore", "ignore"],
        timeout: CLIPBOARD_WRITE_TIMEOUT_MS,
      });
    }
  });

  it("reports none — and never success — when neither route is available", () => {
    const delivery = deliverClipboardText("hi", { spawn: failSpawn, platform: "linux", env: {} });
    expect(delivery).toBe("none");
    expect(clipboardDeliveryLanded(delivery)).toBe(false);
  });

  it("uses OSC-52 instead of the remote host clipboard over SSH", () => {
    const escapes: string[] = [];
    const spawn = (() => { throw new Error("remote bridge must not run"); }) as never;
    expect(isSshSession({ SSH_CONNECTION: "client 22 10.0.0.8 22" })).toBe(true);
    expect(deliverClipboardText("hi", {
      spawn,
      platform: "linux",
      env: { SSH_TTY: "/dev/pts/2" },
      writeEscape: (sequence) => { escapes.push(sequence); }
    })).toBe("osc52");
    expect(escapes).toHaveLength(1);
  });

  it("/copy-context claims success exactly when the shared probe says the text landed", async () => {
    // Before the fix this path emitted OSC-52 and then printed "Clipboard bridge unavailable",
    // disagreeing with `/copy` about the same clipboard in the same terminal.
    const out = capture();
    await handleCopyCommand({ io: out.io, json: false, text: "context blob", target: "context" });
    const text = out.text();
    // A real terminal here has at least the OSC-52 route, so the receipt must not deny the copy.
    expect(text).toContain("Copied");
    expect(text).not.toContain("no clipboard bridge (pbcopy/xclip/…) and no OSC-52 route");
  });

  it("a captured `/copy` asks no tmux, whoever runs it there", async () => {
    vi.stubEnv("TMUX", "/tmp/tmux-of-the-person,1,0");
    const out = capture();
    await handleCopyCommand({ io: out.io, json: false, text: "context blob", target: "context" });
    vi.unstubAllEnvs();
    expect(out.text()).toContain(`\u001b]52;c;${Buffer.from("context blob").toString("base64")}\u0007`);
    expect(out.text()).not.toContain("Ptmux");
  });

  it("still falls back honestly when there is genuinely nothing to copy", async () => {
    const out = capture();
    await handleCopyCommand({ io: out.io, json: false, text: "", target: "context" });
    expect(out.text()).toContain("Nothing to copy yet");
  });
});

import { terminalClipboardCopyText } from "./clipboard-delivery.js";

describe("terminalClipboardCopyText — the TUI's copy route (its stdout is a transcript capture)", () => {
  it("succeeds when a route landed and throws when none did, so no receipt can claim a copy that never happened", () => {
    const escapes: string[] = [];
    expect(() => terminalClipboardCopyText({ spawn: okSpawn, platform: "darwin", env: {} })("x")).not.toThrow();
    expect(() => terminalClipboardCopyText({ spawn: failSpawn, platform: "linux", env: {}, writeEscape: (s) => { escapes.push(s); } })("x")).not.toThrow();
    expect(escapes).toHaveLength(1);
    expect(() => terminalClipboardCopyText({ spawn: failSpawn, platform: "linux", env: {} })("x")).toThrow(/no clipboard route/);
  });

  it("/copy-context with an injected copyText reports the copy that copyText made", async () => {
    const out = capture();
    const copied: string[] = [];
    await handleCopyCommand({
      io: { ...out.io, copyText: (text: string) => { copied.push(text); } },
      json: false,
      text: "context blob",
      target: "context"
    });
    expect(copied).toEqual(["context blob"]);
    expect(out.text()).toContain("Copied");
  });

  it("/copy-context whose copyText finds no route says so and hands over the text", async () => {
    const out = capture();
    await handleCopyCommand({
      io: { ...out.io, copyText: terminalClipboardCopyText({ spawn: failSpawn, platform: "linux", env: {} }) },
      json: false,
      text: "context blob",
      target: "context"
    });
    // The escape may still be written to this (captured) stdout, but it proves nothing: only the
    // copyText route decides the receipt, and it found none.
    expect(out.text()).not.toContain("Copied");
  });
});
