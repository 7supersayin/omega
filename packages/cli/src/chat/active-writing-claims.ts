/**
 * Active writing-swarm file claims and settlement merge mutex.
 *
 * When a writing team runs beside the chat in its isolated copy (`.omega/society-copies/<run>/root`),
 * its assigned files stay reserved until settlement finishes:
 *   - a second writing swarm cannot claim overlapping paths concurrently;
 *   - the main chat agent cannot collide with those files via file mutation tools while the team runs;
 *   - settlement (`bringTheFilesIn`) runs under a per-folder mutex so concurrent settles never race.
 */
import { homedir } from "node:os";
import path from "node:path";
import type { JsonObject, RuntimeMiddleware } from "@omega/core";
import { ownField } from "../own-fields.js";
import { currentHelper } from "../society/member-watch.js";
import { besideNow } from "./beside-scope.js";
import { sanitizeExternalTerminalText } from "./terminal-text-sanitizer.js";

const FILE_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  "file_write",
  "edit_file",
  "file_delete",
  "file_move",
  "batch_edit",
  "multi_edit",
]);

export interface ActiveWritingClaimInput {
  readonly id: string;
  readonly folder: string;
  readonly files: readonly string[];
  readonly job: string;
}

export interface ActiveWritingClaimSnapshot {
  readonly id: string;
  readonly folder: string;
  readonly files: readonly string[];
  readonly job: string;
}

export interface ActiveWritingConflict {
  readonly ownerId: string;
  readonly file: string;
  readonly folder: string;
}

interface StoredClaim {
  readonly id: string;
  readonly folder: string;
  readonly job: string;
  readonly files: readonly string[];
  readonly keys: readonly string[];
}

function normalizePathKey(resolved: string): string {
  return path.resolve(resolved).split(path.sep).join("/").replace(/(?<=.)\/+$/u, "").normalize("NFC").toLowerCase();
}

function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function resolveCandidate(workspaceRoot: string, raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const expanded = /^~[/\\]/u.test(trimmed) ? path.join(homedir(), trimmed.slice(2)) : trimmed;
  return normalizePathKey(path.resolve(workspaceRoot, expanded));
}

function targetPathsOfTool(toolName: string, args: unknown): readonly string[] {
  if (!FILE_MUTATION_TOOLS.has(toolName) || args === null || typeof args !== "object" || Array.isArray(args)) {
    return [];
  }
  const obj = args as JsonObject;
  const found: string[] = [];
  for (const field of ["path", "from", "to"] as const) {
    if (field === "from" && ownField(obj, "copy") === true) continue;
    const value = ownField(obj, field);
    if (typeof value === "string" && value.trim() !== "") found.push(value.trim());
  }
  const ops = ownField(obj, "operations");
  if (Array.isArray(ops)) {
    for (const op of ops) {
      if (op === null || typeof op !== "object" || Array.isArray(op)) continue;
      const value = ownField(op as JsonObject, "path");
      if (typeof value === "string" && value.trim() !== "") found.push(value.trim());
    }
  }
  return found;
}

export class ActiveWritingClaims {
  private readonly claims = new Map<string, StoredClaim>();
  private readonly mergeChains = new Map<string, Promise<void>>();
  private mergingCount = 0;

  acquire(
    input: ActiveWritingClaimInput,
  ):
    | { readonly ok: true; readonly release: () => void }
    | { readonly ok: false; readonly ownerId: string; readonly conflicts: readonly string[] } {
    const folder = path.resolve(input.folder);
    const entries = input.files.map((file) => ({
      file,
      key: normalizePathKey(path.resolve(folder, file)),
    }));
    const conflicts: string[] = [];
    let ownerId: string | undefined;
    for (const existing of this.claims.values()) {
      if (existing.id === input.id) continue;
      for (const entry of entries) {
        if (existing.keys.some((other) => pathsOverlap(entry.key, other))) {
          ownerId ??= existing.id;
          conflicts.push(entry.file);
        }
      }
    }
    if (ownerId !== undefined && conflicts.length > 0) {
      return { ok: false, ownerId, conflicts: [...new Set(conflicts)] };
    }
    this.claims.set(input.id, {
      id: input.id,
      folder,
      job: sanitizeExternalTerminalText(input.job).replace(/\s+/gu, " ").trim().slice(0, 80),
      files: [...input.files],
      keys: entries.map((e) => e.key),
    });
    return {
      ok: true,
      release: () => {
        this.claims.delete(input.id);
      },
    };
  }

  conflictFor(workspaceRoot: string, toolName: string, args: unknown): ActiveWritingConflict | undefined {
    if (this.claims.size === 0) return undefined;
    const targets = targetPathsOfTool(toolName, args);
    if (targets.length === 0) return undefined;
    for (const raw of targets) {
      const key = resolveCandidate(workspaceRoot, raw);
      if (key === undefined) continue;
      for (const existing of this.claims.values()) {
        if (existing.keys.some((claimed) => pathsOverlap(key, claimed))) {
          return { ownerId: existing.id, file: raw, folder: existing.folder };
        }
      }
    }
    return undefined;
  }

  /** Serialize writing-swarm settlements per folder so two settles never race on the workspace snapshot. */
  async withMergeLock<T>(folder: string, work: () => Promise<T>): Promise<T> {
    const key = normalizePathKey(folder);
    const prev = this.mergeChains.get(key) ?? Promise.resolve();
    let releaseLock = (): void => {};
    const gate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const next = prev.then(() => gate);
    this.mergeChains.set(key, next);
    await prev;
    this.mergingCount += 1;
    try {
      return await work();
    } finally {
      this.mergingCount -= 1;
      releaseLock();
      if (this.mergeChains.get(key) === next) {
        this.mergeChains.delete(key);
      }
    }
  }

  isMerging(): boolean {
    return this.mergingCount > 0;
  }

  active(): readonly ActiveWritingClaimSnapshot[] {
    return [...this.claims.values()].map(({ id, folder, files, job }) => ({
      id,
      folder: path.basename(folder) || folder,
      files: files.slice(0, 24),
      job,
    }));
  }
}

/** Prevents the main chat turn from editing files currently owned by a running beside writing swarm. */
export function writingCollisionMiddleware(
  claims: ActiveWritingClaims,
  workspaceRoot: string,
): RuntimeMiddleware {
  return {
    name: "writing-swarm-collision-guard",
    editsArguments: false,
    beforeTool(call) {
      if (besideNow() !== undefined || currentHelper() !== undefined) return undefined;
      const conflict = claims.conflictFor(workspaceRoot, call.name, call.arguments);
      if (conflict === undefined) return undefined;
      const safeFile = sanitizeExternalTerminalText(conflict.file).slice(0, 120);
      const error = `Cannot modify ${safeFile}: a running agent team (${conflict.ownerId}) is currently writing it in an isolated copy. Wait for the team to finish, or stop it first, so changes do not collide.`;
      return {
        result: {
          id: call.id,
          name: call.name,
          ok: false,
          content: { ok: false, error },
          error,
        },
      };
    },
  };
}
