/**
 * @module harness-os/sandbox-docker/workspace-turns
 *
 * Turns between the command containers of one workspace and the file operations the host does in the same
 * directory. Commands run side by side and so do file operations, but the two kinds never overlap: a file
 * operation waits for the running commands, and a command waits for the file operations that run or came first.
 *
 * Service containers take no turn: a service runs until it is stopped, so waiting for one would block the file
 * tools for as long as it lives.
 */
import { ContainerSandboxError } from "./types.js";

/** `command`: a container runs in the workspace. `files`: the host reads or writes it. */
export type WorkspaceTurnKind = "command" | "files";

export interface WorkspaceTurnRequest {
  readonly kind: WorkspaceTurnKind;
  /** Ends the wait. The caller then goes on without a turn and must itself refuse to start on this signal. */
  readonly signal?: AbortSignal | undefined;
}

/** The longest wait for a turn, as for the source containers of `DockerSandbox`. */
export const WORKSPACE_TURN_TIMEOUT_MS = 60_000;

const noTurn = (): void => undefined;

/** The turns of one workspace, inside this provider instance. */
export class WorkspaceTurns {
  private closed = false;
  private commands = 0;
  private files = 0;
  /** File operations still waiting, by arrival; a command yields only to those that came before it. */
  private readonly waitingFiles = new Set<number>();
  private arrivals = 0;
  private readonly wakers = new Set<() => void>();

  /** Wait for a turn and return the function that ends it. Without a request there is nothing to wait for. */
  async take(request: WorkspaceTurnRequest | undefined): Promise<() => void> {
    if (request === undefined) return noTurn;
    const { kind, signal } = request;
    this.arrivals += 1;
    const arrival = this.arrivals;
    const deadline = performance.now() + WORKSPACE_TURN_TIMEOUT_MS;
    if (kind === "files") this.waitingFiles.add(arrival);
    try {
      while (this.isBlocked(kind, arrival)) {
        if (signal?.aborted === true) return noTurn;
        const remaining = deadline - performance.now();
        if (remaining <= 0) throw turnTimeout(kind);
        await this.nextChange(remaining, signal);
        if (this.closed) {
          throw new ContainerSandboxError(
            "invalid_workspace",
            "Workspace is closing and no longer admits operations.",
          );
        }
      }
      return this.begin(kind);
    } finally {
      // A command behind this file operation looks again: it either runs now or has given up.
      if (this.waitingFiles.delete(arrival)) this.wake();
    }
  }

  /** The workspace is being removed: everything that still waits is refused. Running turns end normally. */
  close(): void {
    this.closed = true;
    this.wake();
  }

  private isBlocked(kind: WorkspaceTurnKind, arrival: number): boolean {
    if (kind === "files") return this.commands > 0;
    return this.files > 0 || [...this.waitingFiles].some((earlier) => earlier < arrival);
  }

  private begin(kind: WorkspaceTurnKind): () => void {
    const count = (change: 1 | -1): void => {
      if (kind === "files") this.files += change;
      else this.commands += change;
    };
    count(1);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      count(-1);
      this.wake();
    };
  }

  private wake(): void {
    const wakers = [...this.wakers];
    this.wakers.clear();
    for (const waker of wakers) waker();
  }

  private nextChange(timeoutMs: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        this.wakers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      signal?.addEventListener("abort", done, { once: true });
      this.wakers.add(done);
    });
  }
}

function turnTimeout(kind: WorkspaceTurnKind): ContainerSandboxError {
  const seconds = WORKSPACE_TURN_TIMEOUT_MS / 1000;
  return new ContainerSandboxError(
    "invalid_workspace",
    kind === "files"
      ? `A command is still running in this container workspace after ${seconds} seconds. Its files can be read or changed from the host once the command has ended.`
      : `A file operation is still running in this container workspace after ${seconds} seconds. Commands can run once it has ended.`,
  );
}
