/**
 * @module shell-line-paths
 *
 * The PATH half of the shell-line guard: does an expanded word or redirect target name a protected
 * path once bash has expanded it?
 *
 * - A literal is resolved from every directory the line may be in by then — the starting cwd, and
 *   each static `cd`/`pushd` target earlier in the line (both branches of `&&`/`||` count) — both
 *   lexically and the way the kernel resolves `..` through a symlink; each result goes through the
 *   sandbox's own protected-path matcher (which realpaths it). A path glued to an option counts too:
 *   `--file=.env`, `-f.env`; so does one after `@`, in a `file:` address, in git's `REV:FILE`, in quoted code, the source of a volume mapping, and what a
 *   quoted pattern reaches (`find -name '.env*'`).
 * - A glob is expanded against the disk with bash's rules and every match is checked like a literal;
 *   independently, a pattern that could name a protected path by its spelling is
 *   treated as naming it (`.en?` names `.env`; `s?crets` names `secrets`).
 * - A QUOTED pattern (`'./.git/*'`) is not globbed by bash: the program receives the characters. If
 *   they name no existing file but sit under a protected path, the program itself may expand them
 *   (`find -path`, `zip -x`, `tar --exclude`), so the line is asked about (`unresolvable_path_shape`)
 *   rather than refused — and not at all when the word is an EXCLUSION (`find -not -path P`, `-path P
 *   -prune`, `--exclude=P`, `zip -x P`), which only keeps the program away from the protected path.
 *   A redirect target is opened by bash itself as written, so it is always checked as a plain path.
 * - A word whose value is unknown, or a relative path after a `cd` whose target is not static: reported
 *   as `unresolvable_path_shape` for the approval gate.
 * - A path or glob through a process's `/proc/P/root` or `/proc/P/cwd` link is also checked as the
 *   path it names from `/` or from the cwd (`/proc/self/root/w/.env` as `/w/.env`), which a container
 *   path does not reach through the host's own `/proc`.
 * - A loop runs its body again, and a function runs where it is called: {@link LaterRounds} reads those parts once more, from each
 *   directory that a later round or a call can start in. Where these are too many to follow, the line is asked about.
 * - The guard looks at a bounded number of paths and directories per line. Past that, the rest of the
 *   line was never checked, so with protected paths set it counts as naming one: the line is refused.
 */
import { access, constants, lstat, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os"; import path from "node:path"; import { askDisk } from "./disk-paths.js"; import { readWindowsPrograms, type StartedInText } from "./windows-programs.js"; import { isThisComputer, nativeSpelling, NOTHING_ELSE, pathsOfAddress, temporaryFolders, windowsSpellings, withSlashes, type WindowsSpellings } from "./windows-paths.js";
import { ownCopy } from "./own-fields.js";
import type { ShellField } from "./shell-line-expand.js";
import type { PatternUse, ShellMention } from "./shell-line-mentions.js";
import { expandGlobOnDisk, fieldGlobSegments, literalSegments, matchGlobSegment, normalizeGlobSegments, patternCouldReference, procLinkPaths, patternStarts, procLinkPatterns, segmentHasWildcard, startsAtDrive, textOfSegment, withParents, type FieldGlob, type GlobBudget, type GlobSegment, type PatternStart } from "./shell-line-glob.js";
import { LONGEST_PATH, type PathLookup, type PathReads } from "./path-lookups.js";
import type { ShellScope, ShellStep } from "./shell-line-commands.js";
import type { SandboxCommandUnresolved } from "./types.js";

export interface ShellFieldInfo {
  readonly field: ShellField;
  /** The exact text when the field has no wildcard and no unknown part. */
  readonly literal?: string;
  readonly unknown: boolean;
}

export function shellFieldInfo(field: ShellField): ShellFieldInfo {
  const unknown = field.pieces.some((piece) => piece.kind === "unknown");
  if (unknown || fieldGlobSegments(field.pieces) !== undefined) return { field, unknown };
  return { field, literal: field.pieces.map((piece) => (piece.kind === "lit" ? piece.text : "")).join(""), unknown: false };
}

/** The text of a field as far as the line tells it. */
const textOfField = (field: ShellField): string => field.pieces.map((piece) => (piece.kind === "lit" ? piece.text : "")).join("");

/** A word that reaches the program exactly as given (a direct argv entry: no shell, no globbing). */
export function literalShellField(text: string): ShellFieldInfo {
  return { field: { pieces: [{ kind: "lit", text, glob: false }], unstable: false }, literal: text, unknown: false };
}

export interface ShellPathPolicy {
  /** The workspace: git reads `REV:FILE` from the top of a repository, a folder between the command's and this one. */
  readonly root?: string;
  /** See `ShellLineReadingPolicy.namesOnly`. */
  readonly namesOnly?: true;
  readonly protectedPathOf?: (absolutePath: string) => Promise<string | undefined>;
  /** The command runs on another computer, whose paths are read as they are written. */
  readonly elsewhere?: boolean;
  /** The values the command starts with: on Windows they name the folder for temporary files. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** See `ShellLineGuardPolicy.mayRead`. */
  readonly mayRead?: (absolutePath: string) => Promise<boolean>;
  /** Whether a program may be started from a path that {@link mayRead}. Omitted: that is asked about. */
  readonly mayStart?: (absolutePath: string) => Promise<boolean>;
  readonly protectedTargets?: readonly { readonly path: string; readonly matched: string }[];
  readonly protectedNames?: readonly string[];
  readonly protectedPaths?: readonly string[];
  readonly signal?: AbortSignal;
  /** See {@link GlobBudget.directoryOnHost}: a Docker run lists its workspace, and reads each `..`, through the links the container follows. */
  readonly directoryOnHost?: (directory: string) => Promise<string | undefined>;
  /** See {@link GlobBudget.nameTowardsWorkspace}. */
  readonly nameTowardsWorkspace?: (directory: string) => Promise<string | undefined>;
}

/** How {@link ShellPathTracker.check} is to read a word. */
type CheckOptions = { readonly opened?: boolean; readonly excluded?: boolean; readonly git?: boolean; readonly mention?: ShellMention | undefined; readonly patterns?: PatternUse; readonly inText?: boolean; readonly reopens?: boolean; readonly reads?: boolean; readonly changes?: boolean; readonly readableOnly?: boolean; readonly inside?: QuotedPaths; readonly starts?: boolean; readonly signsIn?: boolean; readonly passedOver?: boolean; readonly asWritten?: "all" | "folder" };

type Report = (factor: SandboxCommandUnresolved["factor"], detail: string, path?: string) => void;

/**
 * Programs that change their own working directory before they open their operands: `env -C DIR`, `git -C DIR`,
 * `make -C DIR`, `tar -C DIR`, `sudo -D DIR`, `pnpm -C DIR`, `ninja -C DIR`, `go -C DIR`, `cargo -C DIR`, `meson -C DIR`.
 */
const CHDIR_PROGRAMS = new Set(["env", "git", "make", "gmake", "bmake", "tar", "gtar", "bsdtar", "sudo", "pnpm", "ninja", "go", "cargo", "meson"]);
/** Long options naming that directory, and their abbreviations (`--dir=`, `--ch`): getopt takes any unique prefix. */
const CHDIR_LONG = ["directory", "chdir", "dir"];
/** Builtins that can move the shell, or run code in it, where no plain `cd DIR` shows. */
const SHELL_STATE_PROGRAMS = new Set(["cd", "pushd", "popd", "builtin", "command", "source", ".", "eval", "exec", "trap", "mapfile", "readarray", "enable"]);
/**
 * The most directories the guard follows at once, for the line (`cd`) or for one command (`-C` hops). Each hop is
 * followed from every directory before it, so the set can double per hop; past this the guard gives up on the line.
 */
const MAX_DIRECTORIES = 1_024;
const MAX_PATHS = 20_000;
const TOO_LARGE_A_GLOB = "a glob too large to expand in advance";
/** A longer path may be on disk although it cannot be looked up. */
const LONGEST_NOT_THERE = 2_000;
/** What a refusal names when the guard gave up: the part of the line it did not check may name any protected path. */
const UNCHECKED = "unknown, because the line names more paths or directories than can be checked (split it into shorter commands)";

/** What is reported for a path that may be read and not changed, in a command that may do either. */
const OWN_SHARE = "a path through a share of this computer: its folder is not known, so it may be a protected file";
const MAY_CHANGE = "the command names this protected path, which may be read, and it is not known to leave it unchanged";

export class ShellPathTracker {
  private readonly cwds = new Set<string>();
  /** Where those of {@link cwds} are that are not on disk: how deep below which directory ({@link isAnother}). */
  private readonly notThere = new Set<string>();
  /** Everything the policy lists, as written and as it really is ({@link isAnother}). */
  private kept: Promise<string[][]> | undefined;
  /** How many of {@link cwds} are the directory the line starts in, as given and as it really is. */
  private startsIn = 0;
  /** Where the current command's program moves to (`-C DIR`): its operands resolve from there too. */
  private commandCwds: string[] = [];
  private cwdUnknown = false;
  /** Where the shell is after a plain `cd DIR` that is the line's first command, until something may move it again. */
  private only: string[] | undefined;
  private walked = false;
  /** bash's leading-dot rule is off (`shopt -s dotglob`, `GLOBIGNORE`): `*` may match `.env`. */
  globRelaxed = false;
  /** The literal words already checked from the directories the line may be in: a loop's repeated words cost one check. */
  private readonly checked = new Set<string>();
  /** The first protected path found, or {@link UNCHECKED} once the guard gave up on a line that has paths to protect. `inWord`: read out of a longer word ({@link namedPlaces}). */
  hit: { readonly matched: string; readonly inWord?: boolean; /** Read out of a quoted pattern that also matches it. */ readonly byPattern?: boolean; /** Matched by a pattern with a part that counts as a `*` ({@link FieldGlob}). */ readonly widened?: boolean; /** It may be read, by a command that only reads. */ readonly readable?: boolean } | undefined;
  /**
   * How many paths of the line were resolved or checked. Past {@link MAX_PATHS} nothing more is looked at, and the guard
   * gives up on the line ({@link giveUp}).
   */
  private paths = 0;
  /** What the folders that its patterns list have cost: past it a pattern is asked about, and the rest of the line is checked. */
  private readonly budget: GlobBudget;
  /** Real paths, each read once for the line. */
  readonly realPath: PathLookup<string>;
  private readonly policy: ShellPathPolicy;
  /** On Windows, for a command that runs there itself: a path has more names there (`windows-paths.ts`). */
  readonly onWindows: boolean;
  /** The folders for temporary files, where Git Bash has its `/tmp`: as given, and as they really are. */
  private temp: readonly string[] = [];
  /** What {@link windowsNames} found: a line often names the same few paths, and each is read from every folder the shell may be in. */
  private readonly windowsRead = new Map<string, WindowsSpellings>();
  /** What {@link readRounds} reads again. */
  readonly parts: LineParts | undefined;
  /** It only looks from the directories of a later round: past a limit the line is asked about, not refused. */
  private readonly isLater: boolean;

  /** `starts`: how many spellings of one folder the line starts in. Each limit counts for one, so that two reach none sooner. */
  constructor(given: ShellPathPolicy, private readonly report: Report, private readonly reads: PathReads, private readonly starts = 1, isLater = false) {
    this.realPath = reads.realPath;
    this.isLater = isLater;
    this.parts = isLater || given.protectedPathOf === undefined ? undefined : new LineParts(() => [this.cwds.size, this.cwdUnknown]);
    const { protectedPathOf, directoryOnHost, nameTowardsWorkspace } = given;
    // no prototype, like the policy it is given: a field nobody set stays unset
    const policy = this.policy = ownCopy<ShellPathPolicy>({
      ...given,
      ...(protectedPathOf !== undefined ? { protectedPathOf: reads.once(protectedPathOf) } : {}),
      ...(directoryOnHost !== undefined ? { directoryOnHost: reads.once(directoryOnHost) } : {}),
      ...(nameTowardsWorkspace !== undefined ? { nameTowardsWorkspace: reads.once(nameTowardsWorkspace) } : {})
    });
    this.onWindows = process.platform === "win32" && directoryOnHost === undefined && given.elsewhere !== true;
    this.budget = ownCopy<GlobBudget>({ starts, listed: { cost: 0 }, named: 0, realPath: this.realPath, ...(policy.signal !== undefined ? { signal: policy.signal } : {}), ...(policy.directoryOnHost !== undefined ? { directoryOnHost: policy.directoryOnHost } : {}), ...(policy.nameTowardsWorkspace !== undefined ? { nameTowardsWorkspace: policy.nameTowardsWorkspace } : {}) });
  }

  /** The rest of the line goes unchecked: report it, and refuse it when there are paths to protect (fail closed). */
  private giveUp(detail: string): void {
    this.report("unresolvable_path_shape", detail);
    if (this.policy.protectedPathOf !== undefined && !this.isLater) this.hit ??= { matched: UNCHECKED };
    this.gaveUp = true;
  }

  private gaveUp = false;

  /**
   * Reads the loops and functions of the line again ({@link LaterRounds}), once all of it was read. `stops`: something was found that
   * refuses the line.
   */
  async readRounds(stops: () => boolean): Promise<void> {
    if (this.parts?.isReadAgain !== true || this.hit !== undefined || this.policy.protectedPathOf === undefined) return;
    const later = new ShellPathTracker(this.policy, this.report, this.reads, this.starts, true);
    [later.temp, later.globRelaxed] = [this.temp, this.globRelaxed];
    const rounds = new LaterRounds(this.parts, later, [...this.cwds], { startsIn: this.startsIn, root: this.policy.root, before: this.policy.env?.["OLDPWD"], stops: () => stops() || later.hit !== undefined || later.gaveUp });
    if (!(await rounds.read()) && !later.gaveUp) this.report("unresolvable_path_shape", "more directories than the guard follows in the rounds of a loop or the calls of a function");
    this.hit ??= later.hit;
    for (const directory of rounds.found) this.cwds.add(directory); // a program of the line may start there, too
  }

  /** Look from `directories` alone, for {@link LaterRounds}. `isUnknown`: the shell may stand somewhere else, too. */
  standIn(directories: readonly string[], isUnknown: boolean): void {
    this.cwds.clear();
    for (const directory of directories) this.cwds.add(directory);
    this.cwdUnknown = isUnknown;
    this.checked.clear();
    this.commandCwds = [];
  }

  /** Every directory a `cd TEXT` in `base` may lead to, as bash reads it first. */
  async leadsTo(base: string, text: string): Promise<string[]> {
    const out = new Set<string>();
    for (const spelling of this.throughProc(fromDirectory(base, text))) for (const directory of [...await this.physical(spelling), ...this.windowsNames(spelling).outside]) out.add(directory);
    for (const directory of [...out]) for (const real of await this.realDirectories(directory)) out.add(real);
    return [...out];
  }

  /** Whether `cd` into `directory` succeeds, as far as the disk tells; of a container's one, whether the host has it. */
  async isDirectory(directory: string): Promise<boolean> {
    if (this.policy.directoryOnHost === undefined) return enters(directory);
    const onHost = await this.policy.directoryOnHost(directory);
    return onHost !== undefined && enters(onHost);
  }

  /** Whether `text` names something from `directory` that is there and no directory. In a container that is not known. */
  async isPlainFile(directory: string, text: string): Promise<boolean> {
    if (this.policy.directoryOnHost !== undefined) return false;
    const place = path.resolve(fromDirectory(directory, text));
    return (await this.realPath(place)) !== undefined && !(await askDisk(place, (each) => stat(each)).then((info) => info.isDirectory(), () => true));
  }

  /** What the words of a direct argv may cost beside {@link MAX_PATHS}. */
  private forWords = 0;
  /** The words of a direct argv are each looked up, however many there are: a command on 20,000 files is not refused for that. */
  allowWords(words: readonly (string | undefined)[]): void {
    this.forWords = words.reduce((sum, word) => sum + 8 + (word?.length ?? 0), 0);
  }

  /** What `read` looks up counts for `words` alone: it neither uses up nor raises the limit of the line that is read next. */
  async apart(words: readonly (string | undefined)[], read: () => Promise<void>): Promise<void> {
    const { paths, forWords } = this;
    this.allowWords(words);
    await read();
    [this.paths, this.forWords] = [paths, forWords];
  }

  /** Spend `count` steps of the budget; false, and the guard gives up, once it is spent. */
  private spend(count: number): boolean {
    this.paths += count;
    if (this.paths <= (MAX_PATHS + this.forWords) * this.starts) return true;
    this.giveUp("more paths than the guard reads for one line");
    return false;
  }

  /** {@link expandGlobOnDisk} within the line's budget. A pattern past it is asked about; the paths it may name are still compared. */
  private async expand(base: string, segments: readonly GlobSegment[]): Promise<string[] | "overflow"> {
    const matches = await expandGlobOnDisk(base, segments, !this.globRelaxed, this.budget);
    if (matches === "overflow") this.report("unresolvable_path_shape", TOO_LARGE_A_GLOB);
    if (matches !== "unread") return matches;
    this.giveUp(TOO_LARGE_A_GLOB);
    return "overflow";
  }

  async start(directory: string, other: string = directory): Promise<void> {
    if (this.onWindows) {
      const folders = temporaryFolders(this.policy.env ?? {}, tmpdir());
      const real = await Promise.all(folders.map((folder) => this.realPath(folder)));
      this.temp = [...new Set([...folders, ...real.filter((folder) => folder !== undefined)])];
    }
    if (other !== directory) this.cwds.add(other);
    await this.addCwd(directory);
  }

  async addCwd(directory: string, from?: string): Promise<void> {
    if (this.cwds.has(directory) || (from !== undefined && (await this.isAnother(directory, from)))) return;
    if (this.cwds.size >= MAX_DIRECTORIES * this.starts) { this.giveUp("more directory changes than the guard follows"); return; }
    if (!this.spend(1)) return;
    this.cwds.add(directory);
    for (const real of await this.realDirectories(directory)) this.cwds.add(real);
    this.startsIn ||= this.cwds.size;
  }

  /**
   * Whether `directory`, reached by a `cd` from `from`, is one more of those that count as one: neither is on disk, and one as deep below
   * the same directory on disk is followed already. A path from either is the same once its `..` lead out, and before that it names nothing
   * that is there. One that is protected, or may have something protected below it, always counts by itself.
   */
  private async isAnother(directory: string, from: string): Promise<boolean> {
    if ((await this.realPath(from)) !== undefined) return false;
    if (this.policy.directoryOnHost !== undefined) return false;
    const found = await this.placeNotThere(directory);
    if (found === undefined) return false;
    const place = `${found.depth}:${found.above}`;
    if (this.notThere.has(place)) return true;
    this.notThere.add(place);
    return false;
  }

  /** How deep below which directory on disk `directory` is, when it is not there and nothing protected may lie below it. */
  async placeNotThere(directory: string): Promise<{ readonly depth: number; readonly above: string } | undefined> {
    const { protectedPathOf, protectedTargets, protectedNames, root, directoryOnHost } = this.policy;
    if (protectedPathOf === undefined || protectedTargets === undefined || root === undefined || directory.length > LONGEST_NOT_THERE) return undefined;
    // Of a container's directories outside the workspace the host tells nothing, but those above the workspace are there.
    const isThere = async (place: string): Promise<boolean> => directoryOnHost === undefined ? (await this.realPath(place)) !== undefined
      : !isOutside(place, root) || (await this.realPath((await directoryOnHost(place)) ?? "")) !== undefined;
    if (await isThere(directory)) return undefined;
    let top = directory;
    let depth = 1;
    for (; !(await isThere(path.dirname(top))); depth += 1) {
      if (path.dirname(top) === top) return undefined;
      top = path.dirname(top);
    }
    const listed = [...protectedTargets.map((entry) => entry.path), ...(protectedNames ?? []).map((name) => path.resolve(root, name))];
    const real = async (place: string): Promise<string> => this.throughLinks((await directoryOnHost?.(place)) ?? place);
    const kept = await (this.kept ??= Promise.all(listed.map(async (entry) => [entry, await real(entry)])));
    for (const each of [top, await real(top)]) if (kept.flat().some((entry) => entry === each || entry.startsWith(each + path.sep))) return undefined;
    for (const each of [directory, path.join(directory, "x")]) if ((await protectedPathOf(each)) !== undefined) return undefined;
    return { depth, above: path.dirname(top) };
  }

  /** Where a path is once the links on its way are followed; the part that is not on disk stays as it is. */
  private async throughLinks(given: string): Promise<string> {
    for (let at = given; ; at = path.dirname(at)) {
      const real = await this.realPath(at);
      if (real !== undefined) return path.join(real, path.relative(at, given));
      if (path.dirname(at) === at) return given;
    }
  }

  /** The folders that the command being read may run in, the likeliest last. */
  folders(): readonly string[] {
    return this.commandCwds.length > 0 ? [...this.commandCwds] : (this.only ?? [...this.cwds]);
  }

  /** Where a directory really is: through the host's links, and through the links a container follows. */
  private async realDirectories(directory: string): Promise<string[]> {
    const real = [await this.realPath(directory), await this.policy.directoryOnHost?.(directory)];
    return real.filter((each) => each !== undefined);
  }

  /**
   * Check one expanded field, the way the file it names would be opened. `opened`: a redirect target,
   * which bash opens exactly as written. `excluded`: an exclusion operand ({@link exclusionOperands}). `git`: a word of a command
   * that {@link readsGitObjects}. `mention`: a word that names no file the command reads ({@link mentionedWords}); it counts only
   * when it is itself one of the policy's `protectedPaths`. `patterns`: whether the program expands it ({@link patternUse}).
   * `reads`: the command only reads what the word names ({@link readWords}). `inText`: a
   * word out of a message or a here-document, which counts only for a name protected in every folder. The file of a build secret is judged so too: a build can copy
   * it from its folder anyway. `inside`: which of the paths beside a quote inside it count. `starts`: the file the command starts
   * ({@link startedFile}). `signsIn`: the key it signs in with ({@link keyFiles}): outside the workspace that is no reading of it.
   * `passedOver`: a word that counts as if it were not there (`wordsPassedOver`), once its value is known. `asWritten`: a word
   * whose names are listed (`all`) or printed (`folder`: the shell only looks into the folder of a pattern). Then a link that a `*` happens
   * to meet is no place that the line names.
   */
  async check(field: ShellFieldInfo, options: CheckOptions = {}): Promise<void> {
    const protectedPathOf = this.policy.protectedPathOf;
    if (protectedPathOf === undefined || this.hit !== undefined) return;
    this.parts?.check(field, options);
    if (field.unknown) { this.report("unresolvable_path_shape", "a word whose value is known only when the line runs"); return; }
    if (options.passedOver === true || (options.asWritten === "folder" && field.literal !== undefined)) return;
    if (field.literal !== undefined) {
      const seen = `${options.mention}:${options.git === true}:${options.opened === true}:${options.excluded === true}:${options.patterns}:${options.inText === true}:${options.reads === true}:${options.changes === true}:${options.readableOnly === true}:${options.starts === true}:${options.signsIn === true}:${options.inside}:${field.literal}`;
      if (this.commandCwds.length === 0 && this.checked.has(seen)) return;
      const equals = field.literal.indexOf("=");
      const glued = /^-[^-]/.test(field.literal) ? field.literal.slice(2) : "";
      const candidates = [field.literal.startsWith("-") ? "" : field.literal, equals > 0 ? field.literal.slice(equals + 1) : "", glued];
      const pattern = options.opened !== true && /[*?[]/.test(field.literal);
      const expands = options.opened !== true && options.excluded !== true && options.patterns !== "no" && /[*?[{]/.test(field.literal);
      const inGit = new Set(options.git === true ? candidates.flatMap(gitPlaces) : []);
      const quoted = new Set(options.excluded === true || options.inside === "none" ? [] : this.quotedPlaces(field.literal, options.inside));
      const reach = expands ? candidates.map((candidate) => patternReach(candidate, this.policy.protectedNames ?? [])) : [];
      const named = reach.flatMap((each) => each.places);
      const secret = options.mention === "loads" ? (/(?:^|[=,])(?:source|src)=([^,]*)/.exec(field.literal)?.[1] ?? "") : ""; // `docker build --secret id=ID,src=FILE`
      const places = new Set([...named, ...inGit, ...candidates.flatMap(namedPlaces), ...quoted, secret].filter((entry) => entry.length > 0));
      for (const candidate of places) {
        for (const absolute of await this.resolve(candidate, inGit.has(candidate) || (options.git === true && named.includes(candidate)))) {
          if (!this.spend(1)) return;
          const matched = await protectedPathOf(absolute);
          if (matched === undefined || (options.reads === true && (await this.policy.mayRead?.(absolute)) === true)) continue;
          if (options.readableOnly === true && (await this.policy.mayRead?.(absolute)) !== true) continue;
          if (options.starts === true && (await this.policy.mayStart?.(absolute)) === true) continue;
          if (options.signsIn === true && this.policy.root !== undefined && isOutside(this.policy.root, absolute)) continue;
          if (named.includes(candidate) && !path.basename(candidate).startsWith(".") && (await this.realPath(absolute)) === undefined) continue; // a pattern finds only what is there
          if ((options.inText === true || candidate === secret) && (this.policy.protectedPaths?.includes(matched) ?? true)) continue;
          if (options.mention !== undefined && !(candidates.includes(candidate) && (this.policy.protectedPaths?.includes(matched) ?? true))) {
            if (options.mention === "asks" || options.mention === "names") this.report("unresolvable_path_shape", "a protected name in a command that lists names or searches for text", matched);
            if (options.mention === "loads") this.report("unresolvable_path_shape", "a program is given this protected file: it can read the file and may show its values", matched);
            if (options.mention === "writes") this.report("unresolvable_path_shape", `the command creates or changes this protected file${options.reopens === true ? ", and may read it back and show it" : ""}`, matched);
            continue;
          }
          if (pattern && !named.includes(candidate) && !quoted.has(candidate) && !(await askDisk(absolute, (each) => lstat(each)).then(() => true, () => false))) {
            if (options.excluded !== true) this.report("unresolvable_path_shape", "a quoted pattern under a protected path, which the program it is given may expand");
            continue;
          }
          if (options.patterns === "maybe" && named.includes(candidate) && !quoted.has(candidate) && expands) {
            this.report("unresolvable_path_shape", "a quoted pattern that matches this protected file, which the program it is given may expand", matched);
            continue;
          }
          const readable = (await this.policy.mayRead?.(absolute)) === true ? { readable: true } : {};
          // What `cp` writes in a folder that may be read is a change of it, as what `tee` writes there.
          const writes = options.changes === true || (options.mention === "writes" && (await this.policy.mayStart?.(absolute)) === true);
          if (!writes && readable.readable === true) {
            this.report("unresolvable_path_shape", MAY_CHANGE, matched);
            continue;
          }
          this.hit = candidates.includes(candidate) ? { matched, ...readable } : { matched, inWord: true, ...(pattern && named.includes(candidate) ? { byPattern: true } : {}), ...readable };
          return;
        }
      }
      if (options.mention !== "text" && reach.some((each) => each.asks)) this.report("unresolvable_path_shape", "a quoted pattern that may match a protected path, which the program it is given may expand");
      if (this.commandCwds.length === 0) this.checked.add(seen);
      return;
    }
    const glob = fieldGlobSegments(field.field.pieces);
    if (glob === undefined) return;
    const lookAt = async (segments: readonly GlobSegment[]): Promise<void> => {
      if (segments.length > 0) for (const absolute of await this.resolve(`${glob.absolute ? "/" : ""}${segments.map(textOfSegment).join("/")}`)) await protectedPathOf(absolute);
    };
    if (options.asWritten !== undefined) {
      const named = options.asWritten === "all" ? glob.segments : glob.segments.slice(0, -1), wild = named.findIndex(segmentHasWildcard);
      await lookAt(wild < 0 ? named : named.slice(0, wild));
      return lookAt(withParents(named, true) ?? []);
    }
    const above = this.policy.namesOnly === true ? withParents(glob.segments, options.mention === "names") : undefined;
    if (above !== undefined) {
      await lookAt(above);
      await this.checkPattern({ ...glob, segments: above }, protectedPathOf, options);
    }
    await this.checkPattern(glob, protectedPathOf, options);
  }

  /** The files a pattern finds, from each folder the line may be in. */
  private async checkPattern(glob: FieldGlob, protectedPathOf: (absolutePath: string) => Promise<string | undefined>, options: { readonly reads?: boolean; readonly changes?: boolean }): Promise<void> {
    const full = glob.absolute || (this.onWindows && startsAtDrive(glob.segments));
    if (!full && this.cwdUnknown) this.report("unresolvable_path_shape", "a relative path after a cd the guard cannot follow");
    const reading = { ...options, widened: glob.widened === true };
    const cwds = [...this.cwds, ...this.commandCwds];
    const tops = this.tops();
    for (const base of full ? tops : cwds) {
      if (await this.checkGlob(base, glob.segments, protectedPathOf, reading)) return;
      const absolute = full ? glob.segments : [...literalSegments(base), ...glob.segments];
      for (const spelling of [absolute, ...this.linked(procLinkPatterns(absolute, cwds))]) {
        if (spelling !== absolute) for (const top of tops) if (await this.checkGlob(top, spelling, protectedPathOf, reading)) return;
        const known = !full && spelling === absolute && startsAtDrive(spelling) ? 1 : 0; // read from `base` above
        for (const { folder, segments } of this.startsOf(spelling, full && spelling === absolute && glob.slashes === 2).slice(known)) if (await this.checkGlob(folder, segments, protectedPathOf, reading)) return;
      }
      if (this.hit !== undefined) return;
    }
  }

  /**
   * Check the glob, expanded from `base` and read as a pattern, for a protected path (recorded as the hit). True when
   * nothing more of the word needs checking.
   */
  private async checkGlob(base: string, segments: readonly GlobSegment[], protectedPathOf: (absolutePath: string) => Promise<string | undefined>, options: { readonly reads?: boolean; readonly changes?: boolean; readonly widened: boolean }): Promise<boolean> {
    if (!this.spend(1)) return true;
    const widened = options.widened ? { widened: true } : {};
    const matches = await this.expand(base, segments);
    if (matches !== "overflow") for (const match of matches) {
      for (const absolute of await this.physical(match)) {
        const matched = await protectedPathOf(absolute);
        if (matched === undefined) continue;
        const readable = (await this.policy.mayRead?.(absolute)) === true;
        if (readable && options.reads === true) continue;
        if (readable && options.changes !== true) { this.report("unresolvable_path_shape", MAY_CHANGE, matched); continue; }
        this.hit = { matched, ...widened, ...(readable ? { readable } : {}) };
        return true;
      }
      if (this.hit !== undefined) return true;
    }
    const pattern = normalizeGlobSegments(base, segments);
    const target = (this.policy.protectedTargets ?? []).find((entry) => patternCouldReference(pattern, entry.path, !this.globRelaxed));
    if (target !== undefined) this.hit = { matched: target.matched, ...widened };
    return this.hit !== undefined;
  }

  /** What a path or glob also names through `/proc` links or as a path on a drive, each at a step of the budget; past it the guard gives up. */
  private linked<T>(spellings: T[] | "overflow", through = "/proc links"): T[] {
    if (spellings !== "overflow") return spellings.length === 0 || this.spend(spellings.length) ? spellings : [];
    this.giveUp(`a path through more ${through} than the guard follows`);
    return [];
  }

  /** The folders on a drive a full pattern is read from on Windows. */
  private startsOf(segments: readonly GlobSegment[], isShare: boolean): PatternStart[] {
    if (!this.onWindows) return [];
    const starts = this.linked(patternStarts(segments, isShare, this.temp), "drives");
    const server = isShare && starts.length === 0 && segments.length > 1 ? segments[0]!.map((token) => (token.kind === "char" ? token.ch : "")).join("") : "";
    if (server !== "" && isThisComputer(server)) this.report("unresolvable_path_shape", OWN_SHARE);
    return starts;
  }

  /** A folder the shell goes to, and what it names through a link of `/proc` in Git Bash: no disk is asked about that one on Windows. */
  private throughProc(spelling: string): string[] {
    return this.onWindows && /^[\/]+proc[\/]/i.test(spelling) ? [spelling, ...this.linked(procLinkPaths(spelling, [...this.cwds]))] : [spelling];
  }

  /** What the programs of the line may open on Windows, each with words of its own reading (`windows-programs.ts`). */
  async readWindowsPrograms(programs: readonly (readonly (string | undefined)[])[], isDirect: boolean, isHandedOn: boolean): Promise<readonly StartedInText[]> {
    const { protectedPathOf, protectedTargets = [], protectedNames = [], env = {} } = this.policy;
    if (!this.onWindows || protectedPathOf === undefined || this.hit !== undefined || programs.length === 0) return [];
    const { matched, questions, started } = await readWindowsPrograms(programs, isDirect, this.cwds, { env, temp: this.temp, targets: protectedTargets, names: protectedNames.filter((name) => !/[\\/]/.test(name)), protectedPathOf, realPath: this.realPath }, isHandedOn);
    if (matched !== undefined) {
      if ((await this.policy.mayRead?.(path.resolve(this.policy.root ?? "", matched))) === true) this.report("unresolvable_path_shape", MAY_CHANGE, matched);
      else this.hit = { matched };
    }
    for (const question of questions) this.report("unresolvable_path_shape", question.detail, question.matched);
    return started;
  }

  /**
   * Where a full path without a drive begins: `/x` and `\x` lie on the drive of the folder that the program runs in, and not on
   * the one that Omega was started from. A program can also go to another drive in a way that is not read here (`C:` in cmd), so
   * what is protected is looked for on the drives of Omega and of the home folder too. A place that is only named is not.
   */
  private tops(): readonly string[] {
    if (!this.onWindows) return ["/"];
    const also = this.policy.namesOnly === true && this.cwds.size > 0 ? [] : ["/", homedir()];
    const tops = new Map([...this.cwds, ...this.commandCwds, ...also].map((folder) => {
      const { root } = path.parse(path.resolve(folder));
      return [root.toLowerCase(), root] as const;
    }));
    return [...tops.values()];
  }

  /** `C:x` is `x` in the folder where that drive stands: the one the line is in when it is on that drive, else the top. */
  private onItsDrive(candidate: string, cwds: readonly string[]): readonly string[] {
    const [, drive, name] = (this.onWindows && this.policy.namesOnly !== true ? ON_DRIVE.exec(candidate) : null) ?? [];
    if (drive === undefined || name === undefined) return [];
    const there = cwds.filter((folder) => folder.toLowerCase().startsWith(drive.toLowerCase()));
    return [`${drive}\\`, ...there].map((folder) => fromDirectory(folder, name));
  }

  /** What a full path also names on Windows. */
  private windowsNames(spelling: string): WindowsSpellings {
    const known = this.onWindows ? this.windowsRead.get(spelling) : NOTHING_ELSE;
    if (known !== undefined) return known;
    const found = windowsSpellings(spelling, this.temp);
    if (found === "overflow") this.linked(found, "drives");
    const read = found === "overflow" ? NOTHING_ELSE : found;
    this.windowsRead.set(spelling, read);
    return read;
  }

  /** The values `for x in WORD` gives `x`: the literal, or what bash's glob expands to. */
  async loopValues(field: ShellFieldInfo): Promise<string[] | undefined> {
    if (field.literal !== undefined) return [field.literal];
    const values = await this.globValues(field);
    this.parts?.list(field, values);
    return values;
  }

  private async globValues(field: ShellFieldInfo): Promise<string[] | undefined> {
    const glob = field.unknown ? undefined : fieldGlobSegments(field.field.pieces);
    if (glob === undefined || field.field.pieces.some((piece) => piece.kind === "digits")) return undefined;
    const found = new Set<string>();
    const slash = /\/*$/.exec(textOfField(field.field))![0]; // `*/` gives `app/`, so `${d}.env` is `app/.env`
    const full = glob.absolute || (this.onWindows && startsAtDrive(glob.segments));
    for (const base of full ? this.tops() : [...this.cwds]) {
      const starts = [{ folder: base, written: glob.absolute ? "/" : "", segments: glob.segments }, ...(full ? this.startsOf(glob.segments, glob.slashes === 2) : [])];
      let isThere = false;
      for (const { folder, written, segments } of starts) {
        const matches = await this.expand(folder, segments);
        if (matches === "overflow") return undefined;
        isThere ||= matches.length > 0;
        for (const match of matches) {
          const below = match.slice(folder.length + (folder.endsWith(path.sep) ? 0 : 1));
          found.add((this.onWindows ? written + withSlashes(below) : full ? match : below) + slash);
        }
      }
      if (!isThere) found.add(textOfField(field.field));
    }
    const above = this.policy.namesOnly === true ? withParents(glob.segments) : undefined;
    if (above !== undefined) found.add(`${glob.absolute ? "/" : ""}${above.map(textOfSegment).join("/")}${slash}`);
    return [...found];
  }

  /**
   * Every directory the line may be in at this point (the caller looks at each, so each costs a step), or undefined after
   * a `cd` the guard cannot follow. `command`: asked for a program that is itself a top-level command of the line
   * (`cd nested && git commit`), which starts where the shell is: after a plain first `cd DIR`, only there.
   */
  possibleCwds(command = false): readonly string[] | undefined {
    if (this.cwdUnknown) return undefined;
    if (command && this.only !== undefined) return this.only;
    return this.spend(this.cwds.size) ? [...this.cwds] : undefined;
  }

  /**
   * Before one command's words are checked: the directories its program moves to (`env -C config cat master.key`
   * reads `config/master.key`). Each `-C` hop is followed from every directory the line may be in, and from the hops
   * before it (`git -C a -C b`, `tar -C a … -C b`). Past {@link MAX_DIRECTORIES}, or the budget, the guard gives up on
   * the line. True when the command has one.
   */
  async enterCommand(fields: readonly ShellFieldInfo[]): Promise<boolean> {
    this.parts?.command(fields);
    this.commandCwds = [];
    if (this.policy.protectedPathOf === undefined || this.hit !== undefined) return false;
    const at = fields.findIndex((field) => field.literal !== undefined && CHDIR_PROGRAMS.has(path.basename(field.literal)));
    if (at < 0) return false;
    const sudo = fields.some((field) => field.literal !== undefined && path.basename(field.literal) === "sudo");
    let bases = [...this.cwds];
    for (let i = at + 1; i < fields.length; i += 1) {
      const word = fields[i]!.literal ?? "";
      const long = /^--([a-z-]+)(?:=(.*))?$/su.exec(word);
      const short = /^-[A-Za-z]*?([CD])(.*)$/su.exec(word); // `-D` moves only sudo; elsewhere it defines (`cmake -DNAME=1`)
      let value: ShellFieldInfo | undefined;
      if (long !== null && long[1]!.length >= 2 && CHDIR_LONG.some((name) => name.startsWith(long[1]!))) {
        value = long[2] !== undefined ? literalShellField(long[2]) : fields[++i];
      } else if (short !== null && (short[1] === "C" || sudo)) {
        value = short[2]!.length > 0 ? literalShellField(short[2]!) : fields[++i];
      } else continue;
      if (value?.literal === undefined) continue; // a word known only when the line runs is reported when it is checked
      if (bases.length * 3 > MAX_DIRECTORIES * this.starts) { // a hop can add a few directories per base
        this.giveUp("more directory changes in one command than the guard follows");
        return false;
      }
      if (!this.spend(bases.length)) return false;
      const next = new Set(bases);
      for (const base of bases) {
        for (const directory of await this.physical(fromDirectory(base, value.literal))) {
          next.add(directory);
          for (const real of await this.realDirectories(directory)) next.add(real);
        }
        for (const directory of this.windowsNames(fromDirectory(base, value.literal)).outside) next.add(directory);
      }
      bases = [...next];
    }
    this.commandCwds = bases.filter((base) => !this.cwds.has(base));
    return this.commandCwds.length > 0;
  }

  /** After one command's words were checked. */
  leaveCommand(): void {
    this.parts?.endCommand();
    this.commandCwds = [];
  }

  /**
   * After `cd DIR` / `pushd DIR`, later relative paths may resolve from DIR too. Called for every command of the line.
   * `plain`: the command certainly runs, once, in this shell, with no assignment or redirect of its own; when it is the
   * line's first command and reads `cd DIR` into a directory that exists, the shell is in DIR afterwards.
   */
  async trackCd(fields: readonly ShellFieldInfo[], home: string | undefined, cdPathSet: boolean, plain = false, sure = false): Promise<void> {
    this.parts?.runs({ kind: "run", fields, home, cdPathSet, sure });
    const first = !this.walked;
    this.walked = true;
    const program = fields[0]?.literal;
    if (fields.length > 0 && (program === undefined || SHELL_STATE_PROGRAMS.has(program))) this.only = undefined;
    let i = program === "builtin" || program === "command" ? 1 : 0;
    const name = fields[i]?.literal;
    if ((name !== "cd" && name !== "pushd") || this.policy.protectedPathOf === undefined || this.hit !== undefined) return;
    this.checked.clear(); // a word may name another file from the new directory
    i = operandOfCd(fields, i);
    const target = fields[i];
    if (target?.literal === "-") return; // a directory the set already holds
    const text = target === undefined ? home : target.literal;
    if (text === undefined || cdPathSet) this.cwdUnknown = true;
    if (text === undefined) return;
    for (const base of [...this.cwds]) {
      for (const spelling of this.throughProc(fromDirectory(base, text))) {
        for (const directory of await this.physical(spelling)) await this.addCwd(directory, base);
        for (const directory of this.windowsNames(spelling).outside) await this.addCwd(directory);
      }
    }
    const options = fields.slice(1, i).map((field) => field.literal ?? "");
    if (!first || !plain || name !== "cd" || fields.length !== i + 1 || !options.every((option) => PLAIN_CD_OPTIONS.has(option))) return;
    if (this.policy.directoryOnHost !== undefined) return; // whether a container's cd succeeds is not read from the host
    const base = [...this.cwds][0]!; // the line's own directory: nothing ran before this cd
    if (!(await enters(path.resolve(base, text)))) return; // the cd fails and the shell stays
    this.only = [];
    for (const directory of [path.resolve(base, text), await physical(base, text, this.realPath)]) {
      this.only.push(directory, (await this.realPath(directory)) ?? directory);
    }
  }

  /**
   * The paths quoted code in a word names. The sandbox's own scan reads the same ones from the line's first directory, so here
   * they count once the line may be in another one, when they are absolute or that scan takes them apart, and in a container,
   * whose words have no other scan.
   */
  private quotedPlaces(text: string, inside: QuotedPaths | undefined): string[] {
    const elsewhere = this.policy.directoryOnHost !== undefined || this.cwds.size > this.startsIn || this.commandCwds.length > 0;
    const counts = (piece: string): boolean => (inside === undefined ? elsewhere || breaksInWords(piece) : inside === "all" || /[\\/.]/.test(piece));
    return codePathPieces(text).filter((piece) => counts(piece) || path.isAbsolute(piece) || (this.onWindows && ON_DRIVE.test(piece)));
  }

  /** The folders above the directories the line may be in, up to the workspace. */
  private foldersAbove(): string[] {
    const root = this.policy.root;
    const out = new Set<string>();
    if (root !== undefined) for (let directory of this.cwds) {
      while (directory !== root && directory.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`)) out.add(directory = path.dirname(directory));
    }
    return [...out];
  }

  /** Every absolute path a word can name (`above`: also from the {@link foldersAbove}): from each possible cwd, lexically, through symlinked `..` and through `/proc` links. */
  private async resolve(candidate: string, above = false): Promise<string[]> {
    if (!path.isAbsolute(candidate) && this.cwdUnknown) this.report("unresolvable_path_shape", "a relative path after a cd the guard cannot follow");
    const out = new Set<string>();
    const cwds = [...this.cwds, ...this.commandCwds, ...(above ? this.foldersAbove() : [])];
    const spellings = path.isAbsolute(candidate) ? [candidate] : [...cwds.map((base) => fromDirectory(base, candidate)), ...this.onItsDrive(candidate, cwds)];
    for (const spelling of spellings) {
      if (this.windowsNames(spelling).ownShare) this.report("unresolvable_path_shape", OWN_SHARE);
      for (const each of [spelling, ...this.linked(procLinkPaths(spelling, cwds))]) for (const absolute of await this.physical(each)) out.add(absolute);
    }
    return [...out];
  }

  /**
   * Where an absolute, unnormalised spelling can lead: lexically and, when it has a `..`, as the kernel resolves it (`..`
   * leaves the REAL parent of a symlink) and as the sandbox's process does ({@link ShellPathPolicy.directoryOnHost}).
   */
  private async physical(spelling: string): Promise<string[]> {
    const out = new Set(await this.placesOf(spelling));
    for (const each of this.windowsNames(spelling).places) for (const place of await this.placesOf(each)) out.add(place);
    return [...out];
  }

  /** The same for a path as it is written. */
  private async placesOf(given: string): Promise<string[]> {
    if (!this.onWindows || !WITHOUT_DRIVE.test(given)) return await this.placesOnDrive(given);
    const out = new Set<string>();
    for (const top of this.tops()) for (const place of await this.placesOnDrive(`${top.slice(0, -1)}${given}`)) out.add(place);
    return [...out];
  }

  private async placesOnDrive(spelling: string): Promise<string[]> {
    const out = new Set([path.resolve(spelling)]);
    const parents = spelling.split(SEPARATOR).filter((segment) => segment === "..").length; // each reads a real path
    if (parents === 0 || !this.spend(parents)) return [...out];
    out.add(await kernelPath(spelling, this.realPath));
    const onHost = await this.policy.directoryOnHost?.(spelling);
    if (onHost !== undefined) out.add(onHost);
    return [...out];
  }
}

/** All that stands beside a quote, only what is written like a path (with a separator or a dot), or none. */
type QuotedPaths = "all" | "paths" | "none";

const FIND_NAME_TESTS = new Set(["-path", "-ipath", "-name", "-iname", "-wholename", "-iwholename", "-regex", "-iregex"]);
const EXCLUDE_ATTACHED = /^--(?:exclude|exclude-dir|ignore|ignore-dir|ignore-pattern|ignore-glob|extend-exclude|(?:testPath|coveragePath|modulePath|watchPath)IgnorePatterns)=/;
const EXCLUDE_OPTION = /^--(?:exclude|exclude-dir|ignore|ignore-dir|ignore-pattern|ignore-glob|extend-exclude|(?:testPath|coveragePath|modulePath|watchPath)IgnorePatterns)$/;

const isNot = (word: string | undefined): boolean => word === "!" || word === "-not";
const isOr = (word: string | undefined): boolean => word === "-o" || word === "-or";
/** What `find` does with a file: without one of these it prints every file for which the whole expression is true. */
const FIND_ACTS = /^-(?:f?print0?|f?printf|f?ls|exec|execdir|ok|okdir|delete)$/;
/** How many tests of one command are read for {@link findLeavesOut}; each reads the whole expression. Past it a test counts as reading. */
const MAX_FIND_TESTS = 256;
const FIND_RUNS = /^-(?:exec|ok)(?:dir)?$/;

/** The words of a `find` expression, without those of the commands it runs (`-exec grep -o … ;`). */
function findExpression(words: readonly (string | undefined)[]): (string | undefined)[] {
  let runs = false;
  return words.map((word) => {
    const inside = runs;
    runs = runs ? word !== ";" && word !== "+" : FIND_RUNS.test(word ?? "");
    return inside ? undefined : word;
  });
}

/**
 * Whether `find` is sure to leave out what its name test at `at` matches: `! TEST` with no other branch around it (one before it
 * is fine when this one says what to print or run), or a branch
 * `TEST -prune` with `-o` and what is printed or run after it. Anything else counts as reading, such as a second `!`, a negated
 * group, a `,`, a test before `TEST -prune`, or something run earlier in the expression.
 */
function findLeavesOut(words: readonly (string | undefined)[], at: number): boolean {
  const before = words.slice(words.findIndex((word) => word !== undefined && path.basename(word) === "find") + 1, at);
  if (words.includes(",") || before.some((word, index) => FIND_ACTS.test(word ?? "") || (isNot(word) && before[index + 1] === "("))) return false;
  if (isNot(words[at - 1])) {
    return !isNot(words[at - 2]) && !otherBranch(words.slice(at + 2), "(", ")", true) && !otherBranch(before.slice(0, -1).reverse(), ")", "(", !words.slice(at + 2).some((word) => FIND_ACTS.test(word ?? "")));
  }
  // What is no folder goes on to the next branch, as it would without this one.
  const ahead = before.filter((word, index) => !(word === "-type" && before[index + 1] === "d") && !(word === "d" && before[index - 1] === "-type"));
  const branch = [...ahead].reverse().find((word) => word !== "(");
  const startsBranch = isOr(branch) || ahead.every((word) => word !== undefined && (!word.startsWith("-") || /^-(?:[HLP]|maxdepth|xdev|mount)$/.test(word)));
  if (!startsBranch || words.some((word) => word === "-depth" || word === "-d" || word === "-delete")) return false; // -prune does nothing with -depth
  const past = (index: number): number => (words[index] === ")" ? past(index + 1) : index);
  let next = at + 2;
  while (isOr(words[next]) && FIND_NAME_TESTS.has(words[next + 1] ?? "")) next += 3; // ( TEST -o -name OTHER ) -prune
  if (next > at + 2 && words[next] !== ")") return false;
  next = past(next);
  if (words[next] !== "-prune") return false;
  next = past(next + 1);
  const opened = words.slice(0, next).filter((word) => word === "(").length - words.slice(0, next).filter((word) => word === ")").length;
  return opened === 0 && isOr(words[next]) && words.slice(next).some((word) => FIND_ACTS.test(word ?? ""));
}

/** Whether an `-o` stands beside the place `words` lead away from: in its group or one around it. Outside every group, `outermost` says whether it counts. */
function otherBranch(words: readonly (string | undefined)[], opens: string, closes: string, outermost: boolean): boolean {
  let depth = 0;
  let found = false;
  for (const word of words) {
    if (word === opens) depth += 1;
    else if (word === closes && depth > 0) depth -= 1;
    else if (word === closes) { if (found) return true; }
    else if (isOr(word) && depth === 0) found = true;
  }
  return found && outermost;
}

/**
 * The words of one command that only EXCLUDE paths from what a program walks: `find … -not -path P`
 * / `! -name P`, `find … -path P -prune -o`, `--exclude=P` / `--exclude P` (and `-dir`, `--ignore`, `--ignore-pattern`), and
 * `zip … -x P…`. Used only for quoted patterns (see {@link ShellPathTracker.check}).
 */
export function exclusionOperands(fields: readonly ShellFieldInfo[]): Set<ShellFieldInfo> {
  const out = new Set<ShellFieldInfo>();
  const words = findExpression(fields.map((field) => field.literal));
  const zip = fields.some((field) => field.literal !== undefined && path.basename(field.literal) === "zip");
  const prunes = words.includes("-prune");
  let tests = 0;
  for (let i = 0; i < fields.length; i += 1) {
    const word = fields[i]!.literal;
    const next = fields[i + 1];
    if (word === undefined) continue;
    if (FIND_NAME_TESTS.has(word) && next !== undefined) {
      if ((prunes || isNot(words[i - 1])) && (tests += 1) <= MAX_FIND_TESTS && findLeavesOut(words, i)) out.add(next);
    }
    else if (EXCLUDE_ATTACHED.test(word)) out.add(fields[i]!);
    else if (EXCLUDE_OPTION.test(word) && next !== undefined) out.add(next);
    else if (zip && (word === "-x" || word === "--exclude")) {
      for (let j = i + 1; j < fields.length && fields[j]!.literal?.startsWith("-") !== true; j += 1) out.add(fields[j]!);
    }
  }
  return out;
}

/** The git commands that take a repository's address (`host:repo`) or a branch mapping (`a:b`), not `REV:FILE`. */
const GIT_REMOTE_COMMANDS = new Set(["clone", "remote", "fetch", "pull", "push", "ls-remote", "submodule", "send-pack", "fetch-pack"]);

/** Whether the words are a git command in which `REV:FILE` and `:/FILE` name files. */
export function readsGitObjects(words: readonly (string | undefined)[]): boolean {
  let at = words.findIndex((word) => word !== undefined && path.basename(word) === "git");
  if (at < 0) return false;
  do at += /^(?:-[Cc]|--(?:git-dir|work-tree|namespace))$/.test(words[at] ?? "") ? 2 : 1;
  while (words[at]?.startsWith("-") === true);
  return !GIT_REMOTE_COMMANDS.has(words[at] ?? "");
}

/** The files a word of such a command names: after a `:`, up to the next one, without pathspec magic (`:/`, `:(top)`). git skips what follows `:!` or `:(exclude)`. */
function gitPlaces(word: string): string[] {
  if (/^:(?:[!^]|\([^)]*exclude)/.test(word)) return [];
  const places = withoutWebAddresses(word).replace(/^:\([^)]*\)/, ":").split(":").slice(1);
  return places.map((place) => (word.startsWith(":") ? place.replace(/^\/+/, "") : place)).filter(couldBePath);
}

/** `text` without the `https://host/path` of its web addresses, which names no file; `file:` and a drive (`C://`) stay. */
export const withoutWebAddresses = (text: string): string => text.replace(/(?<![\w.\/~+@%-])(?!fileb?:)[a-z][a-z0-9+-]+:\/\/(?!\/)[\w.\/~+@%-]*/giu, " ");

/** No file has a longer path or name. */
const couldBePath = (text: string): boolean => text.length > 0 && text.length <= 4_096 && !/[^/]{256}/.test(text);

/**
 * A word, and the paths a tool reads out of it: after an `@` (curl's `@FILE`), in a `file:` address, and before the `:/` of a
 * volume mapping (`FILE:/in/container`). What follows another `:` is on another machine (`host:FILE`), a field or a list.
 */
function namedPlaces(word: string): string[] {
  const out = [word];
  const add = (place: string | undefined): void => { if (place !== undefined && couldBePath(place)) out.push(place); };
  const at = word.indexOf("@");
  if (at >= 0) { add(word.slice(at + 1)); add(word.slice(word.lastIndexOf("@") + 1)); }
  for (const each of pathsOfAddress(word)) add(each);
  const mapped = word.indexOf(":/", process.platform === "win32" && /^[A-Za-z]:[\\/]/.test(word) ? 2 : 0); // not the `:` of a drive
  if (mapped > 0) add(word.slice(0, mapped));
  return out;
}

/** Where a command's text breaks into words, for the sandbox's own scan of it. */
export const WORD_BREAK = /[\s;&|<>(){}\[\]]+/g;

/**
 * The paths in a word that holds code, such as `'.env','utf8'`: between quotes or backticks, as the value of a comma-separated
 * `key=value` list (`type=bind,source=.ssh`), and where {@link namedPlaces} says. A bare `.git` is not one of them, because
 * lists of folders to skip name it (`['.git','node_modules']`); a path inside it is. `git`: see {@link readsGitObjects}.
 */
export function quotedPathPieces(word: string, git: boolean): string[] {
  return word.split(/(?:\\*["'`])+/)
    .flatMap((part) => (part.includes(",") ? [...part.matchAll(/(?:^|,)\w[\w-]*=([^,]*)/g)].map((match) => match[1]!) : [part]))
    .flatMap((part) => [...namedPlaces(part), ...(git ? gitPlaces(part) : [])])
    .map((place) => (place.indexOf("=") > 0 ? place.slice(place.indexOf("=") + 1) : place))
    .filter((place) => place !== "" && place !== "." && place !== ".." && place !== ".git");
}

/** Whether a path has a character at which a text breaks into words, such as the blank in `my folder/a.txt`. */
const breaksInWords = (piece: string): boolean => /[\\/]/.test(piece) && piece.search(WORD_BREAK) >= 0;

/** {@link quotedPathPieces} of a whole text, for the words that hold a quote, a backtick or a comma, and for what stands between two of those. */
function codePathPieces(text: string): string[] {
  if (!/["'`,]/.test(text)) return [];
  const git = readsGitObjects(text.split(/[\s"'`,()[\]{}]+/));
  const between = quotedPathPieces(text, git).filter((piece) => breaksInWords(piece) && couldBePath(piece) && !piece.includes("\n"));
  return [...text.split(WORD_BREAK).filter((word) => /["'`,]/.test(word)).flatMap((word) => quotedPathPieces(word, git)), ...between].filter((piece) => !/^-|[*?$]/.test(piece));
}

/**
 * What a quoted pattern that a tool expands (`find -name '.env*'`) may reach: the protected `names` its parts match, and the
 * text before its first wildcard, as a word on its own would. `asks`: only a part with a wildcard among its first two characters
 * matches one (`*env*`), and not another file with the same ending: `*`, `*.test.*` and `*.local` are for files in general.
 * `.git` counts with a path behind it, since `.git*` is mostly `.gitignore`. A pattern that leaves files out (`!P`, git's `:!P`)
 * reaches nothing.
 */
function patternReach(pattern: string, names: readonly string[]): { readonly places: readonly string[]; readonly asks: boolean } {
  if (/^(?:!|:(?:[!^]|\([^)]*exclude))/.test(pattern)) return { places: [], asks: false };
  if (pattern.length > 4_096) return { places: [], asks: !/[\s"'`]/.test(pattern) }; // code and data have one of these
  const places = new Set<string>();
  let asks = false;
  // A `/` in brackets does not end a part. No name has one, so `?` matches at least as much.
  for (const text of braceChoices(pattern.replace(/^:(?:\([^)]*\)|\/)/, "").replace(/\[[^\]/]*\/[^\]]*\]/g, "?"))) {
    const parts = text.split("/");
    const first = parts.findIndex((part) => /[*?[]/.test(part));
    if (first === -1) { places.add(text); continue; }
    const [start, wildcard] = parts[first]!.split(/([*?[])/, 2);
    // `.env.*` starts with `.env`; `secrets.*key` and `secrets?` are mostly text to search for.
    const begins = start!.startsWith(".") ? start!.replace(/\.$/, "") : wildcard === "*" ? start! : "";
    // Without a folder before it, the beginning counts only when it is a protected name.
    const counts = first > 0 || names.some((name) => path.basename(name).toLowerCase() === begins.toLowerCase());
    const reached = new Set(counts ? [begins] : []);
    for (const [index, part] of parts.entries()) {
      if (index < first) continue;
      const last = index === parts.length - 1;
      const glob = fieldGlobSegments([{ kind: "lit", text: part, glob: true }])?.segments[0];
      const matches = (name: string): boolean => (glob === undefined ? name === part : matchGlobSegment(glob, name, false, true));
      const matched = names.filter((name) => !(last && name === ".git") && matches(name));
      if (!/^.?[*?[]/su.test(part)) matched.forEach((name) => reached.add(name));
      else asks ||= matched.some((name) => (name.startsWith(".") || !/^[^*?[]\*$/su.test(part)) && !matches(name.replace(/[a-z]+/i, (stem) => "z".repeat(stem.length))));
    }
    if (first === parts.length - 1) reached.delete(".git");
    reached.delete("");
    for (const name of reached) places.add([...parts.slice(0, first), name].join("/"));
  }
  return { places: [...places], asks };
}

/** `a{b,c}` as `ab` and `ac`. Past 64 of them, whatever follows the first `{` may match anything. */
function braceChoices(pattern: string): string[] {
  let texts = [pattern];
  for (;;) {
    const next = texts.flatMap((text) => {
      const group = /^(.*)\{([^{}]*)\}(.*)$/su.exec(text);
      return group === null ? [text] : group[2]!.split(",").map((choice) => `${group[1]}${choice}${group[3]}`);
    });
    if (next.length > 64) return [pattern.replace(/\{.*$/su, "*")];
    if (next.every((text, index) => text === texts[index])) return next;
    texts = next;
  }
}

const PLAIN_CD_OPTIONS = new Set(["-L", "-P", "--"]);

/** Whether `cd` into `directory` succeeds: it is a directory the shell may search. */
async function enters(directory: string): Promise<boolean> {
  const isDirectory = await askDisk(directory, (each) => stat(each)).then((info) => info.isDirectory(), () => false);
  return isDirectory && (await askDisk(directory, (each) => access(each, constants.X_OK)).then(() => true, () => false));
}

const SEPARATOR = path.sep === "/" ? "/" : /[\\/]/;
/** `C:x`: a drive, and no separator behind it. */
const ON_DRIVE = /^([a-z]:)([^\\/].*)$/is;
/** `/x` and `\x`; two of them begin the name of a share. */
const WITHOUT_DRIVE = /^[\\/](?![\\/])/;

function isOutside(folder: string, place: string): boolean {
  const below = path.relative(folder, place);
  return path.isAbsolute(below) || below.split(path.sep)[0] === "..";
}

/** The absolute, unnormalised spelling of `candidate` seen from `base`: its `..` are kept for {@link kernelPath}. */
function fromDirectory(base: string, candidate: string): string {
  return path.isAbsolute(candidate) ? candidate : base === "/" ? `/${candidate}` : `${base}/${candidate}`; // two slashes would name a share on Windows
}

/** Resolve `candidate` from `base` the way the kernel does ({@link kernelPath}). */
export function physical(base: string, candidate: string, realPath: PathLookup<string>): Promise<string> {
  return kernelPath(nativeSpelling(fromDirectory(base, candidate)), realPath);
}

/** Resolve an absolute spelling the way the kernel does: `..` leaves the REAL parent of a symlink. */
async function kernelPath(spelling: string, realPath: PathLookup<string>): Promise<string> {
  const { root } = path.parse(spelling);
  let current = root;
  for (const segment of spelling.slice(root.length).split(SEPARATOR)) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") current = path.dirname((await realPath(current)) ?? current);
    else current = current.length > LONGEST_PATH ? `${current}${path.sep}${segment}` : path.join(current, segment); // joining rereads it all
  }
  return current;
}

/** The index of what a `cd` or `pushd` at `at` is given: the word behind its options. */
function operandOfCd(fields: readonly ShellFieldInfo[], at: number): number {
  let i = at + 1;
  while (fields[i]?.literal?.startsWith("-") === true && fields[i]!.literal !== "-") i += 1;
  return i;
}

/** The checks of one command, or of the words of a list or a test, and from where they were made. */
interface Look {
  readonly kind: "look";
  /** The words of the command, for a program that moves by itself ({@link ShellPathTracker.enterCommand}). */
  readonly fields?: readonly ShellFieldInfo[];
  readonly checks: (readonly [field: ShellFieldInfo, options: CheckOptions])[];
  /** The patterns in the list of a `for`, with the names they gave. */
  readonly lists: (readonly [field: ShellFieldInfo, values: ReadonlySet<string>])[];
  /** What else depends on where the shell stands, such as the repository that `git` finds. */
  readonly others: ((tracker: ShellPathTracker) => void | Promise<void>)[];
  /** They were made from the first so many directories of the line; `isUnknown`: and the shell might stand somewhere else. */
  readonly made: number;
  readonly isUnknown: boolean;
  /** Where they were made from since. */
  readonly from: Set<string>;
}

/** A command, as far as it may move the shell. `sure`: see `ShellStep`. */
interface Run {
  readonly kind: "run";
  readonly fields: readonly ShellFieldInfo[];
  readonly home: string | undefined;
  readonly cdPathSet: boolean;
  readonly sure: boolean;
}

interface Part {
  readonly kind: "part";
  readonly scope: ShellScope;
  /** Of a loop: its list, which is read once. */
  head: LinePart[];
  parts: LinePart[];
  readonly step: { readonly sure: boolean; readonly name?: string };
  /** How often a loop runs at most. */
  rounds: number;
}

type LinePart = Look | Run | Part | Extract<ShellStep, { kind: "branch" }> | { readonly kind: "ways"; readonly ways: LinePart[][] };

/** So many checks and commands of a line are kept; a longer line that has to be read again is asked about. */
const MAX_KEPT = 200_000;
const MOVES = new Set(["cd", "pushd", "popd"]);

/** What a line does, in order and in the parts it has, kept while the line is read. */
export class LineParts {
  readonly parts: LinePart[] = [];
  private readonly open: Part[] = [];
  /** Where the next one goes: to the line, to the part that is open, or to one of the ways a command is read in. */
  private readonly into: LinePart[][] = [this.parts];
  private look: Look | undefined;
  private kept = 0;
  private repeats = false;
  private moves = false;

  constructor(private readonly now: () => readonly [directories: number, isUnknown: boolean]) {}

  /** Whether the line has a loop or a function, and something that moves the shell. */
  get isReadAgain(): boolean {
    return this.repeats && this.moves;
  }

  get isWhole(): boolean {
    return this.kept <= MAX_KEPT;
  }

  private keep(part: LinePart): void {
    this.kept += 1;
    if (this.isWhole) this.into.at(-1)!.push(part);
  }

  private current(fields?: readonly ShellFieldInfo[]): Look {
    if (this.look !== undefined && fields === undefined) return this.look;
    const [made, isUnknown] = this.now();
    this.look = { kind: "look", ...(fields === undefined ? {} : { fields }), checks: [], lists: [], others: [], made, isUnknown, from: new Set() };
    this.keep(this.look);
    return this.look;
  }

  command(fields: readonly ShellFieldInfo[]): void {
    this.current(fields);
  }

  endCommand(): void {
    this.look = undefined;
  }

  check(field: ShellFieldInfo, options: CheckOptions): void {
    if (field.unknown || options.passedOver === true) return;
    if (field.literal !== undefined && path.isAbsolute(field.literal) && /^[\w./+~-]+$/.test(field.literal) && !field.literal.includes("/proc/")) return; // the same file from everywhere
    this.kept += 1;
    if (this.isWhole) this.current().checks.push([field, options]);
  }

  list(field: ShellFieldInfo, values: readonly string[] | undefined): void {
    if (values !== undefined) this.current().lists.push([field, new Set(values)]);
  }

  also(other: (tracker: ShellPathTracker) => void | Promise<void>): void {
    this.current().others.push(other);
  }

  runs(run: Run): void {
    this.look = undefined;
    this.moves ||= MOVES.has(programOf(run.fields).name ?? "");
    if (run.fields.length > 0) this.keep(run);
  }

  /** How many parts are open: {@link leaveTo} closes those that the line itself does not. */
  get depth(): number {
    return this.open.length;
  }

  enter(scope: ShellScope, step: { readonly sure: boolean; readonly name?: string }): void {
    this.look = undefined;
    this.repeats ||= scope === "loop" || scope === "function";
    const part: Part = { kind: "part", scope, step, head: [], parts: [], rounds: Infinity };
    this.keep(part);
    this.open.push(part);
    this.into.push(part.parts);
  }

  leaveTo(depth: number): void {
    this.look = undefined;
    for (; this.open.length > depth; this.open.pop()) this.into.pop();
  }

  branch(step: Extract<ShellStep, { kind: "branch" }>): void {
    this.look = undefined;
    this.keep(step);
  }

  /** The list of the loop that is open was read: it gives so many words. */
  listWasRead(count: number): void {
    const part = this.open.at(-1);
    this.look = undefined;
    if (part?.scope !== "loop") return;
    [part.head, part.parts, part.rounds] = [part.parts, [], count];
    this.into[this.into.length - 1] = part.parts;
  }

  /** The next command is read once for each value of the variables in it: `read` for one of them. */
  async ways(count: number, read: () => Promise<void>): Promise<void> {
    if (count <= 1) return read();
    const ways: LinePart[][] = [];
    this.keep({ kind: "ways", ways });
    this.into.push([]);
    this.nextWay = () => {
      this.look = undefined;
      ways.push(this.into[this.into.length - 1] = []);
    };
    try {
      await read();
    } finally {
      this.look = undefined;
      this.into.pop();
    }
  }
  nextWay: () => void = () => undefined;
}

/** What a command runs, past `builtin` and `command`, and where that stands. */
function programOf(fields: readonly ShellFieldInfo[]): { readonly name: string | undefined; readonly at: number } {
  const at = fields[0]?.literal === "builtin" || fields[0]?.literal === "command" ? 1 : 0;
  return { name: fields[at]?.literal, at };
}

/** Where the shell came from last (`cd -`), and what `popd` goes back to, for one directory it may stand in. */
interface Way {
  readonly before: Set<string>;
  readonly stacks: Map<string, readonly string[]>;
}
type Places = Map<string, Way>;

/** Where the shell may stand. `stayed`: only if a `cd` failed although its directory is there. */
interface Standing {
  readonly at: Places;
  readonly stayed: Places;
  isUnknown: boolean;
}

/** Commands times directories that are read again, rounds of one loop, and calls in one another. Past these the line is asked about. */
const MAX_STEPS = 60_000;
const MAX_ROUNDS = 64;
const MAX_CALLS = 48;
/** More `..` in one word than this are not followed. */
const MAX_UPS = 40;
/** Stands for a directory that a program may make, whatever its name is. */
const NEW_FOLDER = "-new-folder-";
/** Directories a `pushd` puts aside. */
const MAX_STACK = 16;
/** Programs after which a directory they are given may be gone. */
const TAKES_AWAY = /^g?(?:chmod|chown|ln|mv|rename|rm|rmdir|trash|umount|unlink)$/;
const ONLY_UP = /^\.\.?(?:\/+\.\.?)*\/*$/;

/**
 * Reads the loops and the functions of a line again. The first reading takes each command once, in the order of the text, from every
 * directory the shell may be in by then; but the second round of a loop starts where the first one ended (`for i in 1 2; do cat k; cd
 * keys; done`), and a function runs where it is called. This one follows the shell through the rounds and the calls until they lead to
 * no other directory, and has the checks of a command made from those it was not checked from before. What it finds only ever adds to
 * what the first reading found.
 */
class LaterRounds {
  private readonly order: ReadonlyMap<string, number>;
  private readonly functions = new Map<string, Part[]>();
  /** The names of directories that the line may take away, and whether it may be any. */
  private readonly gone = new Set<string>();
  private anyGone = false;
  /** Directories the line makes. */
  private readonly made = new Set<string>();
  private readonly there = new Map<string, Promise<boolean>>();
  /** The most `..` in one word of the line. */
  private ups = 0;
  private readonly leads = new Map<string, Promise<{ readonly isThere: boolean; readonly to: readonly string[] }>>();
  private readonly calls = new Map<string, { isOpen: boolean; isAsked: boolean; readonly ends: Standing }>();
  /** Where a `break`, a `continue` or a `return` leaves the loops and the function that are read now. */
  private exits: { readonly scope: "loop" | "function"; readonly ends: Standing; readonly goesOn: Standing }[] = [];
  private steps = 0;
  private callsOpen = 0;
  private isLost = false;
  /** The directories the first reading did not know. */
  readonly found = new Set<string>();

  constructor(private readonly line: LineParts, private readonly tracker: ShellPathTracker, known: readonly string[], private readonly given: { readonly startsIn: number; readonly root: string | undefined; readonly before: string | undefined; readonly stops: () => boolean }) {
    this.order = new Map(known.map((directory, index) => [directory, index]));
  }

  /** False when there was more to read than is followed. */
  async read(): Promise<boolean> {
    if (!this.line.isWhole) return false;
    this.lookThrough(this.line.parts);
    const start = nowhere();
    const { before } = this.given;
    for (const [directory, index] of this.order) if (index < this.given.startsIn) put(start.at, directory, before !== undefined && path.isAbsolute(before) ? [before] : [], [[]]);
    await this.run(this.line.parts, start);
    return !this.isLost;
  }

  /** Finds the functions, and what the line takes away. */
  private lookThrough(parts: readonly LinePart[]): void {
    const count = ({ field }: ShellFieldInfo): void => {
      const text = textOfField(field);
      if (text.includes("..")) for (const word of text.split(/[\s"'`=,:;(){}<>|&@]+/)) this.ups = Math.max(this.ups, word.split("..").length - 1);
      this.isLost ||= this.ups > MAX_UPS;
    };
    for (const part of parts) {
      if (part.kind === "look") for (const [field] of part.checks) count(field);
      if (part.kind === "run") part.fields.forEach(count);
      if (part.kind === "ways") part.ways.forEach((way) => this.lookThrough(way));
      if (part.kind === "part") {
        const { name } = part.step;
        if (part.scope === "function" && name !== undefined) this.functions.set(name, [...(this.functions.get(name) ?? []), part]);
        this.lookThrough(part.head);
        this.lookThrough(part.parts);
      }
      if (part.kind !== "run") continue;
      const at = part.fields.findIndex(({ literal }) => literal !== undefined && TAKES_AWAY.test(path.basename(literal)));
      if (at < 0) continue;
      this.anyGone ||= part.fields.some(({ literal }) => literal !== undefined && path.basename(literal) === "xargs");
      for (const field of part.fields.slice(at + 1)) {
        this.anyGone ||= field.unknown;
        for (const name of textOfField(field.field).split(/[\\/]/).slice(field.literal === undefined ? 0 : -1)) this.gone.add(name);
      }
    }
  }

  private spend(count: number): boolean {
    this.steps += count;
    this.isLost ||= this.steps > MAX_STEPS;
    return !this.isLost && !this.given.stops();
  }

  private async run(parts: readonly LinePart[], from: Standing): Promise<Standing> {
    let now = from;
    for (const part of parts) {
      if (isNowhere(now) || !this.spend(1)) return now;
      if (part.kind === "look") await this.lookAgain(part, now);
      else if (part.kind === "run") now = await this.command(part, now);
      else if (part.kind === "ways") {
        const ends = nowhere();
        for (const way of part.ways) add(ends, await this.run(way, now));
        now = ends;
      } else if (part.kind === "part" && part.scope !== "function") now = await this.part(part, now);
    }
    return now;
  }

  private async part(part: Part, from: Standing): Promise<Standing> {
    if (part.scope === "subshell") {
      const outer = this.exits;
      this.exits = [];
      await this.run(part.parts, from);
      this.exits = outer;
      return from;
    }
    const ends = part.scope === "loop" ? await this.loop(part, from) : part.scope === "choice" ? await this.choice(part, from) : await this.run(part.parts, from);
    return part.step.sure ? ends : both(ends, from);
  }

  /** An `if` or a `case`: each branch starts where its condition ended. */
  private async choice(part: Part, from: Standing): Promise<Standing> {
    let [start, now] = [from, from];
    const ends = nowhere();
    let first = 0;
    for (const [index, each] of [...part.parts, { kind: "branch", starts: "end" } as const].entries()) {
      if (each.kind !== "branch") continue;
      now = await this.run(part.parts.slice(first, index), now);
      first = index + 1;
      if (each.starts === "then") { start = now; continue; }
      add(ends, now);
      now = each.starts === "case" ? both(start, now) : start; // `;&` goes on in the next one
    }
    return both(ends, start);
  }

  private async loop(part: Part, from: Standing): Promise<Standing> {
    let now = await this.run(part.head, from);
    const starts = both(now, nowhere());
    const ends = both(now, nowhere());
    for (let round = 1; round <= part.rounds; round += 1) {
      const exit = { scope: "loop", ends: nowhere(), goesOn: nowhere() } as const;
      this.exits.push(exit);
      const end = both(await this.run(part.parts, now), exit.goesOn);
      this.exits.pop();
      add(ends, end);
      add(ends, exit.ends);
      now = without(end, starts);
      if (this.isLost || this.given.stops() || (now.at.size + now.stayed.size === 0 && now.isUnknown === starts.isUnknown)) break;
      now.isUnknown &&= !starts.isUnknown;
      add(starts, now);
      this.isLost ||= round >= MAX_ROUNDS;
    }
    return ends;
  }

  private async call(name: string, from: Standing): Promise<Standing> {
    const key = `${name} ${keyOf(from)}`;
    const known = this.calls.get(key);
    if (known !== undefined) {
      known.isAsked ||= known.isOpen;
      return known.ends;
    }
    const call = { isOpen: true, isAsked: false, ends: nowhere() };
    this.calls.set(key, call);
    this.isLost ||= (this.callsOpen += 1) > MAX_CALLS;
    const outer = this.exits;
    for (let round = 1; !this.isLost && !this.given.stops(); round += 1) {
      call.isAsked = false;
      const ends = nowhere();
      for (const body of this.functions.get(name)!) {
        const exit = { scope: "function", ends: nowhere(), goesOn: nowhere() } as const;
        this.exits = [exit];
        add(ends, await this.run(body.parts, from));
        add(ends, exit.ends);
      }
      const more = without(ends, call.ends);
      if (!call.isAsked || more.at.size + more.stayed.size === 0) { add(call.ends, more); break; }
      add(call.ends, more); // it calls itself: from there it goes on where that call ends
      for (const [each, { isOpen }] of this.calls) if (!isOpen) this.calls.delete(each);
      this.isLost ||= round >= MAX_ROUNDS;
    }
    this.exits = outer;
    this.callsOpen -= 1;
    call.isOpen = false;
    return call.ends;
  }

  private async command(run: Run, now: Standing): Promise<Standing> {
    const { name, at } = programOf(run.fields);
    if (name === undefined) return now;
    let next: Standing;
    if (at === 0 && this.functions.has(name)) next = await this.call(name, now);
    else if (MOVES.has(name)) next = await this.move(run, name, at, now);
    else if (name === "break" || name === "continue" || name === "return" || name === "exit") {
      const inner = this.exits.filter(({ scope }) => (scope === "function") === (name === "return"));
      for (const exit of name === "exit" ? [] : run.fields.length > at + 1 ? inner : inner.slice(-1)) add(name === "continue" ? exit.goesOn : exit.ends, now);
      next = nowhere();
    } else {
      if (name === "mkdir") this.noteMade(run.fields.slice(at + 1), now);
      return now;
    }
    return run.sure ? next : both(next, now);
  }

  private noteMade(words: readonly ShellFieldInfo[], now: Standing): void {
    for (const { literal } of words) {
      if (literal === undefined || literal.startsWith("-") || !this.spend(now.at.size)) continue;
      for (const base of now.at.keys()) for (let each = path.resolve(base, literal); each.length > base.length && !this.made.has(each); each = path.dirname(each)) this.made.add(each);
    }
  }

  private async move(run: Run, name: string, at: number, now: Standing): Promise<Standing> {
    const next = nowhere(now.isUnknown);
    const i = operandOfCd(run.fields, at);
    const target = run.fields[i];
    const places = [[now.at, next.at], [now.stayed, next.stayed]] as const;
    if (name === "popd" || (name === "pushd" && (target === undefined || target.literal?.startsWith("+") === true))) {
      const goesOneBack = name === "popd" && run.fields.length === at + 1;
      for (const [from, to] of places) for (const [directory, { before, stacks }] of from) for (const stack of stacks.values()) {
        if (stack.length === 0 || !goesOneBack) put(to, directory, before, [stack]);
        for (const [index, back] of stack.entries()) if (index === 0 || !goesOneBack) put(to, back, [directory], [stack.slice(1), ...(name === "pushd" ? [[directory, ...stack.slice(1)]] : [])]);
      }
      return next;
    }
    if (target?.literal === "-") {
      for (const [from, to] of places) for (const [directory, { before, stacks }] of from) {
        if (before.size === 0) put(to, directory, before, stacks.values());
        for (const back of before) put(to, back, [directory], stacks.values());
      }
      return next;
    }
    const text = target === undefined ? run.home : target.literal;
    next.isUnknown ||= text === undefined || run.cdPathSet;
    if (text === undefined) return both(next, now);
    if (now.isUnknown && path.isAbsolute(text)) for (const each of (await this.leadsTo(path.parse(text).root, text)).to) put(next.at, each, [], [[]]);
    const mayBeGone = this.anyGone || text.split(/[\\/]/).some((part) => this.gone.has(part));
    for (const [from, to] of places) for (const [directory, { before, stacks }] of from) {
      if (!this.spend(1)) return next;
      const isStayed = to === next.stayed;
      const { isThere, to: leads } = await this.leadsTo(directory, text);
      const put_ = name === "pushd" ? [...stacks.values()].map((stack) => [directory, ...stack].slice(0, MAX_STACK)) : [...stacks.values()];
      if (isThere || !isStayed) for (const each of leads) put(to, each, [directory], put_);
      if (!isThere || mayBeGone) put(to, directory, before, stacks.values());
      else if (!ONLY_UP.test(text)) put(next.stayed, directory, before, stacks.values());
    }
    const { root } = this.given;
    if (root !== undefined) for (const directory of next.stayed.keys()) if (isOutside(root, directory) || next.at.has(directory)) next.stayed.delete(directory);
    return next;
  }

  /**
   * Where a `cd TEXT` in `directory` leads. One that is not there may be made by a program. From there a path leads to something that is there
   * now only by its `..`, so for each directory on disk a few stand for all the new ones below it: as many, one in the other, as a word has `..`.
   */
  private leadsTo(directory: string, text: string): Promise<{ readonly isThere: boolean; readonly to: readonly string[] }> {
    const key = `${directory}\0${text}`;
    let known = this.leads.get(key);
    if (known === undefined) this.leads.set(key, known = this.findOut(directory, text));
    return known;
  }

  private async findOut(directory: string, text: string): Promise<{ readonly isThere: boolean; readonly to: readonly string[] }> {
    const to = await this.tracker.leadsTo(directory, text);
    if (this.made.has(to[0]!) || (await this.isThere(to[0]!))) return { isThere: true, to };
    const mayBeAnother = this.anyGone || this.gone.has(path.basename(to[0]!));
    if (!mayBeAnother && (await this.tracker.isPlainFile(directory, text))) return { isThere: false, to: [] };
    const others = new Set<string>();
    for (const each of to) {
      const place = await this.tracker.placeNotThere(each);
      if (place === undefined) others.add(each);
      else for (let deep = 0, folder = place.above; deep <= this.ups; deep += 1) others.add(folder = path.join(folder, NEW_FOLDER));
    }
    return { isThere: false, to: [...others] };
  }

  private isThere(directory: string): Promise<boolean> {
    let known = this.there.get(directory);
    if (known === undefined) this.there.set(directory, known = this.tracker.isDirectory(directory));
    return known;
  }

  /** The checks of a command, made from the directories they were not made from before. */
  private async lookAgain(look: Look, now: Standing): Promise<void> {
    const places = [...now.at.keys(), ...now.stayed.keys()].filter((directory) => !look.from.has(directory) && !((this.order.get(directory) ?? Infinity) < look.made));
    const isUnknown = now.isUnknown && !look.isUnknown;
    if ((places.length === 0 && !isUnknown) || !this.spend(places.length)) return;
    for (const directory of places) {
      look.from.add(directory);
      if (!this.order.has(directory) && path.basename(directory) !== NEW_FOLDER) this.found.add(directory);
    }
    const { tracker } = this;
    tracker.standIn(places, isUnknown);
    if (look.fields !== undefined) await tracker.enterCommand(look.fields);
    const program = look.fields === undefined ? undefined : programOf(look.fields);
    const entered = program?.name === "cd" || program?.name === "pushd" ? look.fields![operandOfCd(look.fields!, program.at)] : undefined;
    for (const [field, options] of look.checks) {
      if (this.given.stops()) break;
      if (field !== entered || field.literal === undefined) { await tracker.check(field, options); continue; }
      const enterable: string[] = [];
      for (const directory of places) if (!(await tracker.isPlainFile(directory, field.literal))) enterable.push(directory);
      tracker.standIn(enterable, isUnknown); // a `cd` into a file opens nothing, and the shell stays
      if (enterable.length > 0) await tracker.check(field, options);
      tracker.standIn(places, isUnknown);
    }
    for (const [field, values] of look.lists) {
      const found = this.given.stops() ? [] : await tracker.loopValues(field);
      this.isLost ||= found?.every((value) => values.has(value)) !== true; // the loop has other names there than those that were read
    }
    for (const other of look.others) if (!this.given.stops()) await other(tracker);
    tracker.leaveCommand();
  }
}

const isNowhere = ({ at, stayed, isUnknown }: Standing): boolean => at.size + stayed.size === 0 && !isUnknown;
const nowhere = (isUnknown = false): Standing => ({ at: new Map(), stayed: new Map(), isUnknown });

function put(to: Places, directory: string, before: Iterable<string>, stacks: Iterable<readonly string[]>): void {
  let way = to.get(directory);
  if (way === undefined) to.set(directory, way = { before: new Set(), stacks: new Map() });
  for (const each of before) way.before.add(each);
  for (const stack of stacks) way.stacks.set(stack.join("\0"), stack);
}

function add(to: Standing, more: Standing): void {
  for (const [into, from] of [[to.at, more.at], [to.stayed, more.stayed]] as const) for (const [directory, { before, stacks }] of from) put(into, directory, before, stacks.values());
  to.isUnknown ||= more.isUnknown;
}

function both(first: Standing, second: Standing): Standing {
  const out = nowhere();
  add(out, first);
  add(out, second);
  return out;
}

/** What `now` has and `known` does not. */
function without(now: Standing, known: Standing): Standing {
  const out = nowhere(now.isUnknown);
  for (const [to, from, had] of [[out.at, now.at, known.at], [out.stayed, now.stayed, known.stayed]] as const) for (const [directory, { before, stacks }] of from) {
    const way = had.get(directory);
    const isNew = way === undefined || [...before].some((each) => !way.before.has(each)) || [...stacks.keys()].some((each) => !way.stacks.has(each));
    if (isNew) put(to, directory, before, stacks.values());
  }
  return out;
}

/** Each text in quotes, so that no text can look like two of them. */
const quoted = (texts: Iterable<string>): string => [...texts].map((text) => JSON.stringify(text)).sort().join(",");
const keyOfPlaces = (places: Places): string =>
  [...places].map(([directory, { before, stacks }]) => `${JSON.stringify(directory)}:${quoted(before)}|${quoted(stacks.keys())}`).sort().join(";");
const keyOf = ({ at, stayed, isUnknown }: Standing): string => `${isUnknown} ${keyOfPlaces(at)} / ${keyOfPlaces(stayed)}`;
