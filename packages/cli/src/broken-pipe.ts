/** Streams that should end quietly when their reader disappears. */
export interface ErrorEventStream {
  on(event: "error", listener: (error: NodeJS.ErrnoException) => void): unknown;
}

/** A closed pipe (EPIPE) or a gone terminal (EIO): the reader went away; nothing is wrong with the command. */
export function isReaderGone(error: NodeJS.ErrnoException): boolean {
  return error.code === "EPIPE" || error.code === "EIO";
}

/** The same for a terminal that a chat runs in: once its descriptor is closed, a read or a write fails with EBADF. */
export function isTerminalGone(error: NodeJS.ErrnoException): boolean {
  return isReaderGone(error) || error.code === "EBADF";
}

let shutdownExits = false;

/** The chat's shutdown has a time limit and exits by itself: a gone reader must not cut it short. */
export function leaveExitToShutdown(): void {
  shutdownExits = true;
}

let endThroughShutdown: (() => void) | undefined;

/**
 * The full-screen chat saves the running turn while it shuts down. A write to a terminal that was just closed can fail
 * before the hang-up signal is handled: it starts that shutdown too, rather than ending the process at once. Returns
 * what takes this back.
 */
export function onReaderGoneShutDown(shutDown: () => void): () => void {
  endThroughShutdown = shutDown;
  return () => {
    if (endThroughShutdown === shutDown) endThroughShutdown = undefined;
  };
}

/** Whether a full-screen chat runs or is just shutting down. Only then is EBADF its terminal going away; any other command crashes on it. */
const chatHasTerminal = (): boolean => shutdownExits || endThroughShutdown !== undefined;

/**
 * Avoid turning a closed terminal or pipe into an uncaught exception. Other stream errors are
 * deliberately re-thrown so they keep their normal crash and telemetry path.
 */
export function installBrokenPipeHandlers(
  streams: readonly ErrorEventStream[],
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  const handleError = (error: NodeJS.ErrnoException): void => {
    if (!isReaderGone(error) && !(isTerminalGone(error) && chatHasTerminal())) {
      throw error;
    }
    if (shutdownExits) return;
    if (endThroughShutdown !== undefined) return endThroughShutdown();
    exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  };

  for (const stream of streams) {
    stream.on("error", handleError);
  }
}

/**
 * stderr carries diagnostics, not the command's result: when its reader is gone, the command still finishes and exits with
 * its own code. Only the terminal of a full-screen chat ends that chat, as on stdout; a stderr that goes to a file or a pipe
 * does not. Any other error still throws.
 */
export function installDiagnosticsPipeHandler(
  stream: ErrorEventStream & { readonly isTTY?: boolean },
): void {
  stream.on("error", (error) => {
    if (stream.isTTY === true && error.code !== "EPIPE" && isTerminalGone(error) && chatHasTerminal()) {
      if (!shutdownExits) endThroughShutdown?.();
      return;
    }
    if (!isReaderGone(error)) {
      throw error;
    }
  });
}

/**
 * Node sets the terminal back to its normal mode when a readline question ends. On a terminal that is already gone the
 * interface reports that as `setRawMode EIO`, which nothing handled. The interface still closes, so its question ends
 * as at the end of the input. Any other error still throws.
 */
export function endWithClosedTerminal(readline: ErrorEventStream): void {
  readline.on("error", (error) => {
    if (!isReaderGone(error)) {
      throw error;
    }
  });
}
