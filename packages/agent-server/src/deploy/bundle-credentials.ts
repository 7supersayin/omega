// The credentials that a run signs in with stay out of every project it packs: one concern. A file that holds one of them and nothing else is
// left out, whatever its name: the file itself, a hard link to it or a copy. A file that holds one among other things may be part of the
// program, so it is packed as it is, and the caller is told its name. No text of a credential leaves this module.
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, realpathSync, statSync } from "node:fs";

/** A file with a credential is not larger than this. */
export const CREDENTIAL_FILE_MAX_BYTES = 65_536;
/** A shorter text can stand in a file by chance. */
const SHORTEST_COPY = 8,
  SHORTEST_PIECE = 16;

/** The credentials that a deploy signs in with: packing a project leaves the files with them out. */
export interface BundleCredentials {
  /** The files that hold them, asked for at most once and only when a project is packed. One that cannot be read is passed over. */
  readonly files: () => readonly string[];
  /** Told once of each project file with a credential: whether it was left out, or packed because it holds other things too. */
  readonly found: (file: { readonly path: string; readonly leftOut: boolean }) => void;
}

/** What `bundleProject` asks of each file. */
export interface CredentialCheck {
  /** The file holds a credential and nothing else, or is the very file it was read from. */
  isCredential(absolute: string, content: Buffer): boolean;
  /** The file holds the secret part of one among other things. */
  holdsCredential(content: Buffer): boolean;
  found(path: string, leftOut: boolean): void;
}

interface Scope {
  readonly credentials: BundleCredentials;
  /** Read elsewhere than from one of the files, such as from the environment. */
  readonly added: (readonly string[])[];
  readonly told: Set<string>;
  read?: { readonly texts: readonly (readonly string[])[]; readonly names: ReadonlySet<string> };
}

const scope = new AsyncLocalStorage<Scope>();

/** Runs `operation` with these credentials left out of every project that it packs. */
export function withBundleCredentials<T>(credentials: BundleCredentials, operation: () => T): T {
  return scope.run({ credentials, added: [], told: new Set() }, operation);
}

/** Adds a credential that this run signs in with, by its parts, the secret one last. Outside of `withBundleCredentials` it does nothing. */
export function leaveOutOfBundles(...parts: readonly string[]): void {
  scope.getStore()?.added.push(parts);
}

const partsOf = (text: string): string[] => text.split(/\s+/u).filter((part) => part !== "");

function readFiles(files: readonly string[]): NonNullable<Scope["read"]> {
  const texts: string[][] = [],
    names = new Set<string>();
  for (const file of files)
    try {
      const real = realpathSync(file),
        stat = statSync(real);
      // A pipe is read once, by the command itself.
      if (!stat.isFile() || stat.size > CREDENTIAL_FILE_MAX_BYTES) continue;
      texts.push(partsOf(readFileSync(real, "utf8")));
      names.add(real);
    } catch {
      /* What cannot be read is refused where it is used. */
    }
  return { texts, names };
}

/** The check for the project that is packed now, or undefined when no credential is known. */
export function bundleCredentials(): CredentialCheck | undefined {
  const here = scope.getStore();
  if (here === undefined) return undefined;
  here.read ??= readFiles(here.credentials.files());
  const { names } = here.read,
    texts = [...here.read.texts, ...here.added].filter((parts) => parts.length > 0);
  if (texts.length === 0) return undefined;
  const copies = texts
      .map((parts) => ({ text: parts.join("\n"), secret: Buffer.from(parts.at(-1)!) }))
      .filter(({ text }) => text.length >= SHORTEST_COPY),
    secrets = [...new Set(texts.map((parts) => parts.at(-1)!))]
      .filter((secret) => secret.length >= SHORTEST_PIECE)
      .map((secret) => Buffer.from(secret));
  return {
    isCredential: (absolute, content) =>
      names.has(absolute) ||
      (content.length <= CREDENTIAL_FILE_MAX_BYTES &&
        copies.some(
          ({ text, secret }) =>
            content.includes(secret) && partsOf(content.toString("utf8")).join("\n") === text,
        )),
    holdsCredential: (content) => secrets.some((secret) => content.includes(secret)),
    found: (path, leftOut) => {
      if (here.told.has(path)) return;
      here.told.add(path);
      here.credentials.found({ path, leftOut });
    },
  };
}
