/**
 * One async storage for all of Omega on Node 22 and 23.
 *
 * There, every AsyncLocalStorage that was ever used is copied to every new promise. Omega has about a hundred of them, and a
 * piece of an answer passes some two hundred promises: a third of the work of a chat was this copying. Node 24 keeps one map
 * for each async path instead, and a new promise costs nothing. This is the same on top of one storage of the older Node:
 * each AsyncLocalStorage is a key in a map that never changes, and `run` sets a new map. As in every Node, the end of a `run`
 * brings back the value of its own storage only: what `enterWith` gave another one inside it stays.
 *
 * The launcher contains this file (scripts/bundle.mjs) and calls it before anything else is loaded, so it may import only
 * what Node ships.
 */
import asyncHooks, { AsyncLocalStorage } from "node:async_hooks";
import { syncBuiltinESMExports } from "node:module";

type Values = ReadonlyMap<object, unknown>;

/** Node 24 and later do this themselves, unless they were told not to. */
export function copiesEachStorage(version = process.versions.node): boolean {
  return Number.parseInt(version, 10) < 24;
}

/** A class to use as AsyncLocalStorage, whose storages all live in `one`. */
export function sharedAsyncStorage(
  one = new AsyncLocalStorage<Values>(),
): typeof AsyncLocalStorage {
  class SharedAsyncLocalStorage<T> extends AsyncLocalStorage<T> {
    private readonly otherwise: T | undefined;
    private readonly called: string;

    constructor(options?: { readonly defaultValue?: T; readonly name?: string }) {
      super();
      this.otherwise = options?.defaultValue;
      this.called = options?.name === undefined ? "" : String(options.name);
    }

    get name(): string {
      return this.called;
    }

    private valuesWith(value: unknown): Values {
      return new Map(one.getStore()).set(this, value);
    }

    override getStore(): T | undefined {
      const values = one.getStore();
      const value = values?.get(this) as T | undefined;
      return value === undefined && values?.has(this) !== true ? this.otherwise : value;
    }

    override run<R, Args extends unknown[]>(
      value: T,
      work: (...args: Args) => R,
      ...args: Args
    ): R {
      const before = one.getStore();
      const mine = this.valuesWith(value);
      one.enterWith(mine);
      try {
        return work(...args);
      } finally {
        const after = one.getStore();
        if (after === mine) one.enterWith(before as Values);
        else one.enterWith(this.valuesOf(before, after));
      }
    }

    /** `after`, with the value that this storage had in `before`. */
    private valuesOf(before: Values | undefined, after: Values | undefined): Values {
      const values = new Map(after);
      if (before?.has(this) === true) values.set(this, before.get(this));
      else values.delete(this);
      return values;
    }

    override exit<R, Args extends unknown[]>(work: (...args: Args) => R, ...args: Args): R {
      return this.run(undefined as T, work, ...args);
    }

    override enterWith(value: T): void {
      one.enterWith(this.valuesWith(value));
    }

    override disable(): void {
      const values = new Map(one.getStore());
      if (values.delete(this)) one.enterWith(values);
    }
  }
  Object.defineProperty(SharedAsyncLocalStorage, "name", { value: "AsyncLocalStorage" });
  return SharedAsyncLocalStorage;
}

/** Every AsyncLocalStorage that is made from now on lives in one. Nothing changes where Node does so itself. */
export function useSharedAsyncStorage(version = process.versions.node): boolean {
  if (!copiesEachStorage(version)) return false;
  // A getter in Node, so an assignment is refused.
  Object.defineProperty(asyncHooks, "AsyncLocalStorage", {
    value: sharedAsyncStorage(),
    configurable: true,
    enumerable: true,
    writable: true,
  });
  syncBuiltinESMExports();
  return true;
}
