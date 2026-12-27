// The project's change hub: one concern. While any change stream is open it notices every change to a run's status,
// a thread or what waits for a person, whoever made it, reads the project again, and tells each stream what changed
// as one numbered change. It notices a change three ways: at once when an attempt starts or ends in this server or an
// interrupt changes; within POLL_MS from a cheap signature of the store's rows (a Continue, a cancel, a thread or a
// run another omega dev on the same store wrote); and a run whose owner process died is marked interrupted within
// RECOVER_MS, its tool calls that nobody can answer any more withdrawn. Reads of the project never overlap; one asked
// for while another runs follows it. On a run store that several servers share, the hub keeps the project and looks only
// for what was written since its last look (shared-project.ts): it asks the database once in SHARED_POLL_MS whether anything
// was, and pauses after each look, longer after one that took long.

import { createId } from "@omega/core";
import {
  diffStudioProjectState, STUDIO_CHANGE_DELTA, studioChangeSnapshot, type StudioChangeBody, type StudioChangeDelta, type StudioChangeSnapshot, type StudioInterrupt,
  type StudioProjectState
} from "@omega/studio-protocol";
import type { StudioServerState } from "../routes/route.js";
import { changesOf } from "../runs/postgres-changes.js";
import { follow, followedBy, SharedProject, type FollowedProject } from "./shared-project.js";
import { readStudioProjectState, settledInterrupt, studioChangeSignature } from "./project-state.js";

export const CHANGE_POLL_MS = 100;
export const CHANGE_RECOVER_MS = 1_000;
/** How often a shared run store is asked whether anything was written. */
export const CHANGE_SHARED_POLL_MS = 1_000;
/** The pause after a look at a shared run store: twice as long as the look took, within these. */
const SHARED_PAUSE_MS = 250;
const SHARED_PAUSE_MAX_MS = 500;
/** How long the project of a shared run store is kept after the last page is closed: a page that is loaded again asks only for what is new. */
const SHARED_KEPT_MS = 60_000;

export interface StudioChangeSources {
  read(): Promise<StudioProjectState>;
  signature(): string | Promise<string>;
  settled(id: string): StudioInterrupt | undefined | Promise<StudioInterrupt | undefined>;
  /** Marks runs whose owner is gone as interrupted and withdraws their tool calls (the signature then moves). */
  recover(): void | Promise<void>;
  /** Starts the immediate wakes and the interrupt sync; returns their stop. */
  watch(wake: () => void): () => void;
}

export type StudioChangeListener = (delta: StudioChangeDelta) => void;

export interface StudioChangeSubscription {
  /** The project as of `snapshot.seq`: changes after it follow through the listener. */
  readonly snapshot: StudioChangeSnapshot;
  close(): void;
}

export class StudioChangeHub {
  /** This hub's numbering: a new server (or a reopened store) is another epoch. */
  readonly epoch = createId("changes");
  private seq = 0;
  private current: StudioProjectState | undefined;
  private readonly listeners = new Set<StudioChangeListener>();
  private reading: Promise<void> | undefined;
  private again = false;
  private signature: string | undefined;
  private stopTimers: (() => void) | undefined;
  /** The next look at a shared run store, and when it may be at the earliest. */
  private due: ReturnType<typeof setTimeout> | undefined;
  private notBefore = 0;
  private forgetting: ReturnType<typeof setTimeout> | undefined;
  /** The project on a run store that several servers share: read and followed there, instead of by the sources' `read` and `signature`. */
  private readonly shared: FollowedProject | undefined;

  constructor(
    private readonly sources: StudioChangeSources, private readonly pollMs = followedBy(sources) === undefined ? CHANGE_POLL_MS : CHANGE_SHARED_POLL_MS,
    private readonly recoverMs = CHANGE_RECOVER_MS
  ) { this.shared = followedBy(sources); }

  /** Listens from now on, and reads the project afresh for the snapshot this listener starts from. */
  async open(listener: StudioChangeListener): Promise<StudioChangeSubscription> {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
    try {
      await this.refresh();
      if (this.current === undefined) throw new Error("Studio could not read the project for its change stream");
      return { snapshot: studioChangeSnapshot(this.current, this.epoch, this.seq), close };
    } catch (error) { close(); throw error; }
  }

  /** Reads the project again soon (a change may have happened). */
  wake(): void {
    if (this.shared === undefined) void this.refresh().catch(() => undefined); else this.soon();
  }

  /** Looks at the shared run store as soon as its pause is over; wakes until then ask for the same look. */
  private soon(): void {
    if (this.due !== undefined || this.listeners.size === 0) return;
    this.due = setTimeout(() => {
      this.due = undefined;
      if (this.reading === undefined) void this.refresh().catch(() => undefined);
      else void this.reading.catch(() => undefined).then(() => { this.soon(); });
    }, Math.max(0, this.notBefore - performance.now()));
    this.due.unref();
  }

  /** Resolves once a read that began after this call has finished. */
  private refresh(): Promise<void> {
    if (this.reading !== undefined) {
      this.again = true;
      return this.reading.then(() => this.reading ?? Promise.resolve());
    }
    this.reading = (async () => {
      try {
        do {
          this.again = false;
          if (this.shared !== undefined) { await this.look(this.shared); continue; }
          this.signature = await this.sources.signature();
          let next: StudioProjectState;
          // A read that failed is tried again at the next poll, whether or not the store moved meanwhile.
          try { next = await this.sources.read(); } catch (error) { this.signature = undefined; throw error; }
          await this.publish(next);
        } while (this.again && this.listeners.size > 0);
      } finally { this.reading = undefined; }
    })();
    return this.reading;
  }

  private async look(shared: FollowedProject): Promise<void> {
    const started = performance.now();
    try {
      const takeOver = await shared.look();
      if (this.listeners.size === 0) return;
      const body = takeOver(), first = this.current === undefined;
      this.current = shared.project;
      if (!first && body !== undefined) this.tell(body);
    } finally {
      const now = performance.now();
      this.notBefore = now + Math.min(SHARED_PAUSE_MAX_MS, Math.max(SHARED_PAUSE_MS, 2 * (now - started)));
    }
  }

  private async publish(next: StudioProjectState): Promise<void> {
    const before = this.current;
    if (before === undefined) {
      if (this.listeners.size > 0) this.current = next;
      return;
    }
    const removedIds = Object.keys(before.interrupts).filter((id) => !Object.hasOwn(next.interrupts, id));
    const settledById = new Map<string, StudioInterrupt | undefined>();
    if (removedIds.length > 0) {
      try {
        const entries = await Promise.all(removedIds.map(async (id) => [id, await this.sources.settled(id)] as const));
        for (const [id, interrupt] of entries) settledById.set(id, interrupt);
      } catch (error) {
        this.signature = undefined;
        throw error;
      }
    }
    if (this.listeners.size === 0) return;
    this.current = next;
    const body = diffStudioProjectState(before, next, (id) => settledById.get(id));
    if (body !== undefined) this.tell(body);
  }

  private tell(body: StudioChangeBody): void {
    this.seq += 1;
    const delta: StudioChangeDelta = { kind: STUDIO_CHANGE_DELTA, epoch: this.epoch, seq: this.seq, ...body };
    for (const listener of [...this.listeners]) listener(delta);
  }

  private start(): void {
    const stopWatching = this.sources.watch(() => this.wake());
    const { shared } = this;
    clearTimeout(this.forgetting);
    let asking = false;
    const poll = setInterval(async () => {
      if (shared !== undefined) {
        if (asking || this.reading !== undefined) return;
        asking = true;
        try { if (await shared.moved()) this.wake(); } catch { /* the next tick asks again */ } finally { asking = false; }
        return;
      }
      let now: string;
      try { now = await this.sources.signature(); } catch { return; }
      if (now !== this.signature) this.wake();
    }, this.pollMs);
    const recover = setInterval(async () => { try { await this.sources.recover(); } catch { /* the next tick tries again */ } }, this.recoverMs);
    poll.unref();
    recover.unref();
    this.stopTimers = () => { clearInterval(poll); clearInterval(recover); stopWatching(); };
  }

  private stop(): void {
    this.stopTimers?.();
    this.stopTimers = undefined;
    // Nothing listens: the next listener starts from a fresh read, on a shared run store from what was kept and what is new.
    this.current = undefined;
    this.signature = undefined;
    if (this.due !== undefined) clearTimeout(this.due);
    this.due = undefined;
    const { shared } = this;
    if (shared !== undefined) { this.forgetting = setTimeout(() => { shared.forget(); }, shared.keptMs ?? SHARED_KEPT_MS); this.forgetting.unref(); }
  }
}

const hubs = new WeakMap<StudioServerState, StudioChangeHub>();

/** The server's one change hub (a reload swaps the project into the same state object, so it keeps its hub). */
export function studioChangeHub(state: StudioServerState): StudioChangeHub {
  let hub = hubs.get(state);
  if (hub === undefined) { hub = new StudioChangeHub(serverSources(state)); hubs.set(state, hub); }
  return hub;
}

function serverSources(state: StudioServerState): StudioChangeSources {
  const changes = state.devStore.runStoreExternal ? changesOf(state.devStore.records.threads) : undefined;
  // A run store that a program opened itself, or whose threads store it wrapped, is not known there: it is read whole, by `read` and `signature`.
  const sources: StudioChangeSources = {
    read: () => readStudioProjectState(state),
    signature: () => studioChangeSignature(state),
    settled: (id) => settledInterrupt(state, id),
    recover: () => state.controls.recover(),
    watch: (wake) => {
      // The interrupt rows of runs that pause or ask are made as the rows are synced: keep syncing while this listens.
      const stops = [state.controls.watch(), state.controls.interrupts.subscribe(() => wake()), state.reads.registry.onTouch(() => wake())];
      return () => { for (const stop of stops) stop(); };
    }
  };
  if (changes !== undefined) {
    const shared = new SharedProject(state, changes);
    follow(sources, shared);
    follow(state, shared); // The change stream checks a caller's scope against it.
  }
  return sources;
}
