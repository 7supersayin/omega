import { describe, expect, it } from "vitest";
import {
  installBrokenPipeHandlers,
  installDiagnosticsPipeHandler,
  leaveExitToShutdown,
  onReaderGoneShutDown,
  type ErrorEventStream,
} from "./broken-pipe.js";

class FakeStream implements ErrorEventStream {
  private listener: ((error: NodeJS.ErrnoException) => void) | undefined;

  on(event: "error", listener: (error: NodeJS.ErrnoException) => void): void {
    expect(event).toBe("error");
    this.listener = listener;
  }

  emit(error: NodeJS.ErrnoException): void {
    this.listener?.(error);
  }
}

describe("broken pipe handlers", () => {
  it.each(["EPIPE", "EIO"] as const)("quietly exits for %s on stdout and stderr", (code) => {
    const stdout = new FakeStream();
    const stderr = new FakeStream();
    const exits: number[] = [];
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = 7;
      installBrokenPipeHandlers([stdout, stderr], (exitCode) => exits.push(exitCode));
      const error = Object.assign(new Error(code), { code });
      stdout.emit(error);
      stderr.emit(error);
      expect(exits).toEqual([7, 7]);
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it("re-throws unrelated stream errors", () => {
    const stream = new FakeStream();
    const error = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
    installBrokenPipeHandlers([stream], () => undefined);
    expect(() => stream.emit(error)).toThrow(error);
  });

  it("starts the chat's shutdown instead of ending the process, until that is taken back", () => {
    const stdout = new FakeStream();
    const seen: string[] = [];
    installBrokenPipeHandlers([stdout], () => seen.push("exit"));
    const gone = Object.assign(new Error("EIO"), { code: "EIO" });
    const takeBack = onReaderGoneShutDown(() => seen.push("shutdown"));
    stdout.emit(gone);
    takeBack();
    stdout.emit(gone);
    expect(seen).toEqual(["shutdown", "exit"]);
  });

  it.each(["EIO", "EBADF"])("%s on stdout or on the terminal's stderr starts the chat's shutdown", (code) => {
    const stdout = new FakeStream();
    const stderr = Object.assign(new FakeStream(), { isTTY: true });
    const seen: string[] = [];
    installBrokenPipeHandlers([stdout], () => seen.push("exit"));
    installDiagnosticsPipeHandler(stderr);
    const takeBack = onReaderGoneShutDown(() => seen.push("shutdown"));
    try {
      stdout.emit(Object.assign(new Error(code), { code }));
      stderr.emit(Object.assign(new Error(code), { code }));
      expect(seen).toEqual(["shutdown", "shutdown"]);
      stderr.emit(Object.assign(new Error("EPIPE"), { code: "EPIPE" }));
      expect(seen).toHaveLength(2);
    } finally {
      takeBack();
    }
  });

  it("an ordinary command still crashes on EBADF, and its stderr never ends it", () => {
    const stdout = new FakeStream();
    const stderr = Object.assign(new FakeStream(), { isTTY: true });
    const exits: number[] = [];
    installBrokenPipeHandlers([stdout], (exitCode) => exits.push(exitCode));
    installDiagnosticsPipeHandler(stderr);
    const closed = Object.assign(new Error("EBADF"), { code: "EBADF" });
    expect(() => stdout.emit(closed)).toThrow(closed);
    expect(() => stderr.emit(closed)).toThrow(closed);
    for (const code of ["EPIPE", "EIO"]) stderr.emit(Object.assign(new Error(code), { code }));
    expect(exits).toEqual([]);
  });

  it("a stderr that goes to a file does not end the chat", () => {
    const stderr = new FakeStream();
    installDiagnosticsPipeHandler(stderr);
    const seen: string[] = [];
    const takeBack = onReaderGoneShutDown(() => seen.push("shutdown"));
    try {
      stderr.emit(Object.assign(new Error("EIO"), { code: "EIO" }));
      expect(seen).toEqual([]);
    } finally {
      takeBack();
    }
  });

  it("leaves the exit to a shutdown that is under way", () => {
    const stdout = new FakeStream();
    const exits: number[] = [];
    installBrokenPipeHandlers([stdout], (exitCode) => exits.push(exitCode));
    leaveExitToShutdown();
    const stderr = Object.assign(new FakeStream(), { isTTY: true });
    installDiagnosticsPipeHandler(stderr);
    for (const code of ["EIO", "EBADF"]) {
      stdout.emit(Object.assign(new Error(code), { code }));
      stderr.emit(Object.assign(new Error(code), { code }));
    }
    expect(exits).toEqual([]);
  });
});
