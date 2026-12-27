/**
 * Whether what the person's own `!` line printed can hold passwords. Then it stays on the screen: the model is told that there was such
 * a line, no copy is kept, and nothing else changes. Nothing is refused here and nothing is asked.
 *
 * This is no list for the commands of the model: approval-gate.ts decides about those, by fewer names. Here a wrong yes costs a sentence
 * and a wrong no sends a password away. But who looks at `package.json` or at a test called `secrets.test.ts` wants to talk about it, so
 * only names that people give to files with passwords count, and only where the program can print what stands in the file.
 */
import { type Dirent, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { expandHomeInPath, HOME_TOKEN_PREFIX } from "./home-signs.js";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { regExpExec, regExpTest } from "../own-fields.js";
import { namesPrivateFile } from "./approval-gate.js";
import { splitShellPieces } from "./tui/red-green-shell.js";

/** Where names of files are looked up: the open folder, and where the line ran in there. */
interface Place {
  readonly root: string;
  readonly cwd: string;
  /** The names are out of an output, which can be anybody's text: only what lies in the open folder is looked up for them. */
  readonly isPrint?: boolean;
}

/** `output`: only what the line printed stays with the person. `line`: the line too, for a password can be typed in it. */
export type StaysHere = "output" | "line";

/** `isHeld`: it is known already, from the whole of a long output, that a part of it is out of such a file. */
export function whatStaysHere(
  line: string,
  root: string,
  cwd: string,
  printed: string,
  isHeld = false,
): StaysHere | false {
  if (!isHeld && !ownLineShowsPasswords(line, root, cwd, printed)) return false;
  return onlyShowsFiles(line, { root, cwd }) ? "output" : "line";
}

/** `printed`: with `grep -r` and `git diff` only the output names the files. */
export function ownLineShowsPasswords(
  line: string,
  root: string,
  cwd = ".",
  printed = "",
): boolean {
  const place = { root, cwd };
  return (
    namesPrivateFile(line) ||
    printsPasswordFile(line, place) ||
    // `type config\\secrets.yml`: on Windows this parts folders.
    (line.includes("\\") && printsPasswordFile(line.replaceAll("\\", "/"), place)) ||
    throughAtOnce(looksThrough(printed, { root, cwd: endsIn(line, place), isPrint: true }))
  );
}

/** The same for an output of any length. It is looked through in small pieces: nothing may hold the keys. */
export async function longOutputShowsPasswords(
  line: string,
  root: string,
  cwd: string,
  printed: { readonly stdout: string; readonly stderr: string },
): Promise<boolean> {
  if (ownLineShowsPasswords(line, root, cwd)) return true;
  const place = { root, cwd: endsIn(line, { root, cwd }), isPrint: true };
  for (const text of [printed.stderr, printed.stdout]) {
    const look = looksThrough(text, place);
    for (let at = look.next(); ; at = look.next()) {
      if (at.done === true && at.value) return true;
      if (at.done === true) break;
      await setImmediate();
    }
  }
  return false;
}

function throughAtOnce(look: Generator<undefined, boolean>): boolean {
  let at = look.next();
  while (at.done !== true) at = look.next();
  return at.value;
}

/** Names of files that hold keys or passwords as a whole, in small letters. */
const WHOLE_NAMES = new Set(
  `.credentials .secret .secrets .password .passwords .my.cnf .mylogin.cnf .htpasswd htpasswd .dockercfg .s3cfg .boto _netrc
  .vault_pass .vault_pass.txt .vault-password vault_pass.txt vault-password sasl_passwd wp-config.php kubeconfig auth.json token.json
  keystore.properties rclone.conf terraform.tfstate terraform.tfstate.backup`.split(/\s+/u),
);
const PASSWORD_FILES: readonly RegExp[] = [
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:[._-](?!pub$)[\w.-]*)?$/u,
  /\.(?:key|ppk|p12|pfx|jks|keystore|kdbx?|ovpn|tfvars|kubeconfig)$/u,
  /^(?:.*[_-])?priv(?:ate)?[_-]?key\.pem$/u,
  /^client_secrets?(?:[_.-].*)?\.json$/u,
  /^credentials\.tfrc\.json$/u,
  /(?:service[_-]?account(?:[_-]?(?:key|file|creds))?|firebase-adminsdk.*)\.json$/u,
];
/** `config/secrets.yml`, `aws-credentials.csv`, `secrets.production.json`, `credentials`: the word stands last, but for the name of a place. */
const NAMED_SO =
  /^(?!no[._-])(?:[\w.-]+[._-])??(?:credentials?|creds|secrets?)(?:[._-](?:prod|production|staging|stage|dev|development|local|test|qa|live|global|shared|common|\d+))*(\.[a-z0-9]+)?$/u;
const PASSWORDS_IN_TEXT =
  /^(?!(?:forgot|reset|change|update|new)[._-])(?:[\w.-]+[._-])??(?:passwords?|passwd|passphrase)(\.[a-z0-9]+)?$/u;
/** What such a file is written in. Not program text, pages and tests: `secrets.py` reads a password from somewhere else. */
const DATA = new Set(
  `.json .json5 .jsonc .yml .yaml .toml .ini .cfg .conf .config .properties .env .txt .csv .tsv .xml .plist .dat .db .sh .bash .zsh .fish`.split(
    " ",
  ),
);
/** The form that belongs in the repository, without values. */
const IS_FORM = /(?:^|[._-])(?:example|sample|template|tmpl|tpl|dist|schema)(?:[._-]|$)/u;
const OLDER = /(?:~|\.(?:bak|old|orig|save|backup|copy|swp|gz|bz2|xz|zst|\d+))+$/u;
/** What lies beside them in a folder for such files. */
const BESIDE =
  /^(?:readme|licen[cs]e|makefile|dockerfile|kustomization|package|\.git(?:ignore|keep|attributes))(?:\.|$)/u;

/** Texts of a program in other languages: `locales/en/auth.json`. */
const TEXTS = new Set(
  "locale locales i18n lang langs language languages translations messages".split(" "),
);
const MOST_NAME = 255;

const placeOf = (named: string, { root, cwd }: Place): string =>
  path.resolve(root, cwd, expandHomeInPath(named));

/** Two bars in front name another computer, and a look there can sign in to it. */
const FAR = /^[\\/]{2}/u;
const isRelative = (named: string): boolean =>
  !regExpTest(/^(?:[\\/]|[a-zA-Z]:)/u, named) && !HOME_TOKEN_PREFIX.test(named);

/** Where `named` may be looked up on the disk, else undefined. */
function lookAt(named: string, place: Place): string | undefined {
  if (regExpTest(FAR, named) || (regExpTest(FAR, place.cwd) && isRelative(named))) return undefined;
  const at = placeOf(named, place);
  return place.isPrint === true ? withoutLinks(at, place.root) : at;
}

const isBelow = (root: string, at: string): boolean => {
  const inside = path.relative(root, at);
  return !path.isAbsolute(inside) && inside.split(path.sep)[0] !== "..";
};

/** `at` with every link on the way replaced. Undefined when it lies outside `root`, or a link leads out: that one is not followed. */
function withoutLinks(at: string, root: string): string | undefined {
  if (!isBelow(root, at)) return undefined;
  let now = root;
  let parts = path.relative(root, at).split(path.sep);
  for (let steps = 0; parts.length > 0; steps += 1) {
    if (steps > 200) return undefined;
    const [part = "", ...rest] = parts;
    const link = linkAt(path.join(now, part));
    const to = link === undefined ? undefined : path.resolve(now, link);
    if (link !== undefined && (regExpTest(FAR, link) || !isBelow(root, to!))) return undefined;
    now = to === undefined ? path.join(now, part) : root;
    parts = to === undefined ? rest : [...path.relative(root, to).split(path.sep), ...rest];
  }
  return now;
}

function linkAt(at: string): string | undefined {
  try {
    return readlinkSync(at);
  } catch {
    return undefined;
  }
}

/** `named`: a path as it stands in a line or in an output, from `place` on. An output can have very many: what most of them need comes first. */
function isPasswordFile(named: string, place: Place): boolean {
  const spelled = named.replaceAll("\\", "/");
  const small = spelled.toLowerCase();
  const last = small.slice(small.lastIndexOf("/") + 1).replace(OLDER, "");
  if (last === "" || last.length > MOST_NAME) return false;
  const isSure =
    WHOLE_NAMES.has(last) ||
    PASSWORD_FILES.some((form) => regExpTest(form, last)) ||
    regExpTest(/(?:^|\/)etc\/g?shadow$|(?:^|\/)\.m2\/settings\.xml$/u, small);
  const word = regExpExec(NAMED_SO, last) ?? regExpExec(PASSWORDS_IN_TEXT, last);
  const canBeInside = regExpTest(/(?:^|\/)\.?secrets?\//u, `${place.cwd.toLowerCase()}/${small}`);
  if (!isSure && word === null && !canBeInside) return false;

  const at = placeOf(spelled, place);
  const isInside = !regExpTest(FAR, spelled) && isBelow(place.root, at);
  const parts = (isInside ? path.relative(place.root, at).toLowerCase() : small).split(/[\\/]/u);
  if (regExpTest(IS_FORM, last) || parts.some((part) => part === ".github" || TEXTS.has(part)))
    return false;
  if (isSure) return true;
  // `credentials` alone is an ordinary word unless it is a file, and `./internal/secrets` can be a folder with program text.
  const isWord = (): boolean => {
    const kind = kindOf(lookAt(spelled, place));
    return spelled.includes("/") ? kind !== "folder" : kind === "file";
  };
  const ending = path.posix.extname(last);
  // `/run/secrets/db`, `secrets/prod.yaml`: what lies in such a folder.
  if (parts.slice(0, -1).some((part) => regExpTest(/^\.?secrets?$/u, part)))
    if (!regExpTest(BESIDE, last) && (ending === "" ? isWord() : DATA.has(ending))) return true;
  if (word === null) return false;
  return word[1] === undefined ? isWord() : DATA.has(word[1]);
}

/** They say something of a file, or nothing, and never what stands in it. */
const PRINT_NO_TEXT = new Set(
  `ls ll dir tree rm mv cp ln mkdir rmdir touch chmod chown chgrp stat file test [ basename dirname realpath readlink wc du df find fd
  locate which echo printf cd pushd popd shred trash ssh-add ssh-copy-id scp sftp rsync md5sum shasum sha1sum sha256sum sha512sum cksum
  open code cursor export unset kill`.split(/\s+/u),
);
const LOOK_FOR_WORDS = new Set("grep egrep fgrep zgrep rg ag ack".split(" "));
const STARTS_ANOTHER = new Set(
  "sudo doas env command builtin exec time nohup nice do then else if while until !".split(" "),
);
/** Behind these a file is used and not shown. */
const USES_THE_NEXT = new Set(
  "--key --cert --key-file --kubeconfig --private-key --identity-file".split(" "),
);

function printsPasswordFile(line: string, { root, cwd }: Place): boolean {
  const commands = commandsIn(line);
  // `echo id_rsa | xargs cat`: what is only named here is opened there.
  const isHandedOn = commands.some((text) =>
    regExpTest(/^\s*(?:\S*\/)?(?:xargs|parallel)\b/u, text),
  );
  let now = cwd;
  const isShown = commands.some((text) => {
    const place = { root, cwd: now };
    const read = [...text.matchAll(/(?<!<)<(?![<(])\s*("[^"]*"|'[^']*'|[^\s;&|<>()]+)/gu)].map(
      ([, file]) => file!,
    );
    // `echo "db: ..." >> config/secrets.yml`: what is written there stands in the line.
    for (const [, file] of text.matchAll(/>\|?\s*("[^"]*"|'[^']*'|[^\s;&|<>()]+)/gu))
      read.push(file!);
    const words = wordsOf(text).filter((word) => !regExpTest(/^\d*>>?/u, word));
    const given: string[] = [];
    while (regExpTest(/^\w+=/u, words[0] ?? "") || STARTS_ANOTHER.has(words[0] ?? ""))
      given.push(words.shift()!.replace(/^\w+=/u, ""));
    const program = path.posix.basename(words.shift() ?? "");
    if (program === "cd" || program === "pushd") now = goTo(words[0] ?? "", place);
    // `F=id_rsa; cat $F`
    if (program === "" && commands.length > 1) read.push(...given);
    const isQuiet = PRINT_NO_TEXT.has(program) && !isHandedOn && !showsAllTheSame(words);
    const shown = isQuiet ? [] : [...words];
    const files = program === "git" ? textOfGit(shown) : withoutPattern(program, shown);
    const isUsed = (option = ""): boolean =>
      USES_THE_NEXT.has(option) || (option === "-i" && program === "ssh");
    // `grep TODO *` names the file in front of each line, so the output tells whether it is out of one.
    const isNamed =
      (LOOK_FOR_WORDS.has(program) || (program === "git" && words.includes("grep"))) &&
      !words.some((word) => regExpTest(/^(?:-[a-zA-Z]*h|--no-filename|-I)$/u, word));
    return [...read, ...files].some(
      (word, at, all) => !isUsed(all[at - 1]) && namesOne(word, place, program, isNamed),
    );
  });
  return isShown || handsOneOn(line, commands, { root, cwd: now });
}

/** `cd secrets && grep -n key *`: the names in the output count from there. */
function endsIn(line: string, { root, cwd }: Place): string {
  if (!regExpTest(/\b(?:cd|pushd)\s/u, line)) return cwd;
  return commandsIn(line).reduce((now, text) => {
    const [program, to] = wordsOf(text);
    return to !== undefined && (program === "cd" || program === "pushd")
      ? goTo(to, { root, cwd: now })
      : now;
  }, cwd);
}

const goTo = (to: string, place: Place): string => {
  if (regExpTest(FAR, to)) return to;
  return regExpTest(FAR, place.cwd) && isRelative(to) ? `${place.cwd}/${to}` : placeOf(to, place);
};

const SHOWS =
  "(?:cat|bat|batcat|tac|nl|less|more|head|tail|strings|xxd|hexdump|od|base64|sed|awk|jq|yq|zcat|(?:ba|z)?sh)\\b";
/** `| xargs cat`, `-exec cat {} +`, `cat $(...)`, and a loop with `cat`: the files are named by another command. */
const SHOWS_WHAT_COMES = new RegExp(
  [
    `\\b(?:xargs|parallel)\\s(?:[^|;&]*[\\s/])?${SHOWS}`,
    `\\s-(?:exec|execdir|ok|okdir|x|X)\\s+(?:\\S*/)?${SHOWS}`,
    `(?:^|[\\s;|&(/])${SHOWS}[^|;&]*(?:[$<]\\(|\`)`,
    `(?:\\bread\\b|\\bfor\\b[^;]*(?:[$]\\(|\`)).*\\bdo\\s+(?:\\S*/)?${SHOWS}`,
  ].join("|"),
  "su",
);
const IS_SHOWING = new RegExp(`^${SHOWS}$`, "u");
const MOST_LINE = 4_000;

/** `find . -name '*.yml' -exec cat {} +` names no file, nor does its output: which ones there are is looked up. */
function handsOneOn(line: string, commands: readonly string[], place: Place): boolean {
  if (line.length > MOST_LINE || !regExpTest(SHOWS_WHAT_COMES, line)) return false;
  return commands.some((text) =>
    listedBy(text, place).some(({ piece, forms }) => {
      const isWanted = (name: string): boolean =>
        forms.some((form) => isLike(name.toLowerCase(), form.toLowerCase(), true));
      const { names, isAll } = filesLike(piece, place, isWanted);
      // In a folder with very many files not all of them are looked at.
      return (
        names.some((name) => isOneOfAnyKind(name, place)) || (!isAll && forms.some(canNameOne))
      );
    }),
  );
}

function canNameOne(form: string): boolean {
  const ending = path.posix.extname(form);
  if (ending === "" || regExpTest(STARS, ending)) return true;
  return DATA.has(ending) || PASSWORD_FILES.some((one) => regExpTest(one, `x${ending}`));
}

interface Listed {
  readonly piece: string;
  readonly forms: readonly string[];
}
const ALL: readonly string[] = ["*"];

/** The files that `find`, `ls` and their like list: in which folders, and with which names. */
function listedBy(text: string, place: Place): readonly Listed[] {
  const words = [...wordsOf(text)];
  while (STARTS_ANOTHER.has(words[0] ?? "")) words.shift();
  const program = path.posix.basename(words.shift() ?? "");
  const named = words.filter((word) => !word.startsWith("-"));
  if (program === "ls")
    return (named.length === 0 ? ["."] : named).flatMap((at) => [
      { piece: at, forms: ALL },
      { piece: `${at}/*`, forms: ALL },
    ]);
  let folders = named.filter((word) => kindOf(lookAt(word, place)) === "folder");
  let forms = named
    .filter((word) => regExpTest(STARS, word))
    .map((word) => path.posix.basename(word));
  if (program === "find") {
    const first = words.findIndex((word) => regExpTest(/^[-(!]/u, word));
    folders = first < 0 ? named : words.slice(0, first);
    forms = words.filter(
      (_word, at) =>
        regExpTest(/^-i?name$/u, words[at - 1] ?? "") &&
        !regExpTest(/^(?:-not|!)$/u, words[at - 2] ?? ""),
    );
  } else if (program === "fd" || program === "fdfind") {
    forms = words.flatMap((word, at) => (word === "-e" ? [`*.${words[at + 1] ?? "*"}`] : []));
  } else if (!["rg", "grep"].includes(program)) {
    if (program !== "git" || words[0] !== "ls-files") return [];
  }
  return (folders.length === 0 ? ["."] : folders).map((folder) => ({
    piece: `${folder}/**/*`,
    forms: forms.length === 0 ? ALL : forms,
  }));
}

const SHOWS_FILES = new Set("cat bat batcat less more head tail nl tac".split(" "));
/** Whether nothing stands in the line but programs that show, options, and files that are there. */
function onlyShowsFiles(line: string, place: Place): boolean {
  if (line.length > MOST_LINE || regExpTest(/[$`<>&\n]/u, line)) return false;
  return splitShellPieces(line).every(({ text }) => {
    const [program = "", ...words] = wordsOf(text);
    return (
      SHOWS_FILES.has(program) &&
      words.every((word, at) => {
        if (regExpTest(/^-(?:[a-zA-Z]{1,3}|\d{1,6})$/u, word)) return true;
        if (regExpTest(/^\d{1,6}$/u, word) && regExpTest(/^-[nc]$/u, words[at - 1] ?? ""))
          return true;
        return regExpTest(STARS, word)
          ? filesLike(word, place).names.length > 0
          : kindOf(lookAt(word, place)) !== undefined;
      })
    );
  });
}

/** The commands of a line, also those in `$(…)`, in backticks and in `<(…)`. */
function commandsIn(line: string): readonly string[] {
  const inner: string[] = [];
  let rest = line;
  for (let depth = 0; depth < 8; depth += 1) {
    const next = rest.replace(/(?:\$|<)\(([^()]*)\)|`([^`]*)`/gu, (_all, one, other) => {
      inner.push(String(one ?? other));
      return " ";
    });
    if (next === rest) break;
    rest = next;
  }
  return [rest, ...inner].flatMap((part) =>
    splitShellPieces(part).flatMap(({ text }) => {
      // `(cd secrets && cat keys.txt)`
      const command = text.replace(/^[\s(]+|^\s*\{\s+/u, "").replace(/[\s)]+$/u, "");
      const [, , other] = regExpExec(OTHER_SHELL, command) ?? [];
      return other === undefined
        ? [command]
        : [command, ...splitShellPieces(other).map((one) => one.text)];
    }),
  );
}
/** `bash -c "cd secrets && cat keys.txt"` */
const OTHER_SHELL = /^(?:\S*\/)?(?:ba|z|da)?sh\s+(?:-\w+\s+)*-\w*c\s+(["'])(.*)\1/su;

const wordsOf = (text: string): string[] =>
  (text.match(/(?:"(?:[^"\\]|\\.)*"?|'[^']*'?|\\.|[^\s"'\\])+/gsu) ?? []).map((word) =>
    word.replace(/\\(.)/gsu, "$1").replace(/["']/gu, ""),
  );

/** `cp id_rsa /dev/stdout`, `find . -name id_rsa -exec cat {} +`. */
const showsAllTheSame = (words: readonly string[]): boolean =>
  words.some((word) =>
    regExpTest(
      /^(?:\/dev\/(?:stdout|stderr|tty|fd\/[12])|-exec|-execdir|-ok|-okdir|-x|-X)$/u,
      word,
    ),
  );

/** The first word of `grep` is what is looked for: `rg credentials.json` looks who names that file. */
function withoutPattern(program: string, words: readonly string[]): readonly string[] {
  if (!LOOK_FOR_WORDS.has(program)) return words;
  if (words.some((word) => regExpTest(/^(?:-[a-zA-Z]*[clLq]|--files.*|--count|--quiet)$/u, word)))
    return [];
  if (words.some((word) => regExpTest(/^(?:-[a-zA-Z]*[ef]|--(?:regexp|file).*)$/u, word)))
    return words;
  const at = words.findIndex((word) => !word.startsWith("-"));
  return words.filter((_word, index) => index !== at);
}

/** Of git the commands that show the text of files, and what they are given. */
function textOfGit(words: readonly string[]): readonly string[] {
  const rest = [...words];
  while (rest[0]?.startsWith("-") === true) rest.splice(0, regExpTest(/^-[Cc]$/u, rest[0]) ? 2 : 1);
  const [name, ...given] = rest;
  const isListed = given.some((word) =>
    regExpTest(/^--(?:stat|shortstat|numstat|name-only|name-status|check|quiet)$/u, word),
  );
  if (name === "log" && !given.some((word) => regExpTest(/^(?:-[pu]|--patch|-L.*)$/u, word)))
    return [];
  if (name === "grep") return withoutPattern("grep", given);
  const shows = ["diff", "show", "log", "blame", "annotate", "cat-file", "stash", "whatchanged"];
  return !isListed && shows.includes(name ?? "") ? given : [];
}

/** A word can be a path, a line for another shell (`sh -c "cat id_rsa"`) or a piece of a program. An option uses its file: `--x=FILE`. */
function namesOne(word: string, place: Place, program: string, isNamed: boolean): boolean {
  if (regExpTest(/^--?[\w-]+=/u, word)) return false;
  const pieces = spellings(word).flatMap((one) => one.split(/[\s;&|<>()={},:@"'`]+/u));
  return pieces.some((piece) => {
    if (piece === "") return false;
    if (isPasswordFile(piece, place)) return true;
    const { names, isAll, count = 1 } = namesBehind(piece, place);
    if (isNamed && count > 1) return false;
    if (!isAll && regExpTest(IS_SHOWING, program) && canNameOne(path.posix.basename(piece)))
      return true;
    return names.some((name) => isOneOfAnyKind(name, place));
  });
}

/** `config/{app,secrets}.yml` are two. */
function spellings(word: string): readonly string[] {
  let all = [word];
  if (word.length > 1_000) return all;
  for (let depth = 0; depth < 4 && all.length < 50; depth += 1)
    all = all.flatMap((one) => {
      const [whole, before, choices, behind] =
        regExpExec(/^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/su, one) ?? [];
      return whole === undefined
        ? [one]
        : choices!.split(",").map((choice) => `${before}${choice}${behind}`);
    });
  return all;
}

/** Also `.env` and the folders for keys, which the line itself was looked through for at the beginning. */
const isOneOfAnyKind = (name: string, place: Place): boolean =>
  canBeOne(name, place) &&
  (isPasswordFile(name, place) ||
    (regExpTest(HIDDEN, name) && !regExpTest(IS_FORM, name) && namesPrivateFile(name)));
const canBeOne = (name: string, { root, cwd }: Place): boolean =>
  regExpTest(CAN_BE_ONE, name.startsWith(root) ? name.slice(root.length) : name) ||
  regExpTest(/secret/iu, cwd);
/** What every name of the lists above has: `grep -n` puts another number in front of each line, and most need no closer look. */
const CAN_BE_ONE =
  /secret|cred|pass|key|vault|auth|token|shadow|id_[rde]|\.(?:ppk|p12|pfx|jks|kdb|ovpn|tf)|kubeconfig|wp-config|rclone|service|firebase|(?:^|[\\/])[._]/iu;
const HIDDEN = /(?:^|[\\/])\.[a-zA-Z]/u;

function kindOf(at: string | undefined): "file" | "folder" | undefined {
  if (at === undefined) return undefined;
  try {
    return statSync(at).isDirectory() ? "folder" : "file";
  } catch {
    return undefined;
  }
}

const STARS = /[*?[]/u;
const MOST_LOOKED_AT = 20_000;
/** What is made by programs and holds very much. */
const MADE =
  /^(?:node_modules|\.git|\.?venv|dist|build|coverage|\.next|\.cache|target|vendor|__pycache__)$/u;

/** What `*` and `?` stand for in a path, and where a link leads. */
function namesBehind(piece: string, place: Place): Found {
  if (!regExpTest(STARS, piece))
    return { names: behindLinks(lookAt(piece, place), place.root), isAll: true };
  const found = filesLike(piece, place);
  const count = found.names.length;
  if (count > 200) return { ...found, count };
  const names = found.names.flatMap((name) => [name, ...behindLinks(name, place.root)]);
  return { ...found, names, count };
}

/** `isAll`: false when there were too many to look at them all. */
interface Found {
  readonly names: readonly string[];
  readonly isAll: boolean;
  /** So many files, without what links lead to: `grep` names a file only beside others. */
  readonly count?: number;
}

/** What lies near is looked at first. `isWanted` is asked about the last part in place of what stands there. */
function filesLike(piece: string, place: Place, isWanted?: (name: string) => boolean): Found {
  const at = lookAt(piece, place);
  if (at === undefined) return { names: [], isAll: false };
  const { root: top } = path.parse(at);
  const parts = at.slice(top.length).split(path.sep);
  const first = parts.findIndex((part) => regExpTest(STARS, part));
  if (first < 0) return { names: [at], isAll: true };
  const names: string[] = [];
  let left = MOST_LOOKED_AT;
  const open = [{ folder: path.join(top, ...parts.slice(0, first)), from: first }];
  for (const { folder, from } of open) {
    if (left <= 0) break;
    const isDeep = parts[from] === "**";
    const form = parts[isDeep ? from + 1 : from] ?? "*";
    const next = from + (isDeep ? 2 : 1);
    for (const entry of entriesOf(folder)) {
      left -= 1;
      const name = path.join(folder, entry.name);
      if (isDeep && entry.isDirectory() && !regExpTest(MADE, entry.name))
        open.push({ folder: name, from });
      if (next < parts.length) {
        if (isLike(entry.name, form)) open.push({ folder: name, from: next });
      } else if (isWanted === undefined ? isLike(entry.name, form) : isWanted(entry.name))
        names.push(name);
    }
  }
  return { names, isAll: left > 0 };
}

function entriesOf(folder: string): readonly Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Also a folder on the way can be a link. */
function behindLinks(at: string | undefined, root: string): readonly string[] {
  if (at === undefined) return [];
  try {
    const real = realpathSync(at);
    const inside = path.relative(realpathSync(root), real);
    return real === at ? [] : [path.resolve(root, inside)];
  } catch {
    return [];
  }
}
/** `alsoHidden`: for `find` a `*` stands for the dot at the beginning too. */
function isLike(name: string, part: string, alsoHidden = false): boolean {
  if (part === "*") return alsoHidden || !name.startsWith(".");
  if ((part.match(/\*/gu)?.length ?? 0) > 6) return false;
  if (!alsoHidden && name.startsWith(".") && !part.startsWith(".")) return false;
  const form = part
    .replace(/[.+^${}()|\\]/gu, "\\$&")
    .replace(/\*+/gu, ".*")
    .replaceAll("?", ".")
    .replaceAll("[!", "[^");
  try {
    return regExpTest(new RegExp(`^${form}$`, "u"), name);
  } catch {
    return false;
  }
}

const LOOKED_AT_ONCE = 200_000;
const MOST_FOLDERS = 500;
const ESCAPE = String.fromCharCode(27);
/** `git diff --color=always` */
const COLOURS = new RegExp(`${ESCAPE}\\[[0-9;]*[mK]`, "gu");
const IN_FRONT =
  /^(?:(?:\+\+\+|---) (?:[abciow]\/)?([^\t\n]+)|==> (.+) <==|((?:[A-Za-z]:(?=[\\/]))?(?:[^\s:]{1,400}|[./\\][^\n:]{1,400})):(?=[ \t]*\S))/gmu;
/** `config/secrets.yml:3:`, `+++ b/config/secrets.yml` and `==> config/secrets.yml <==`: what stands behind it is out of that file. */
function* looksThrough(printed: string, place: Place): Generator<undefined, boolean> {
  // One file stands in front of thousands of lines.
  const names = new Set<string>();
  const folders = new Set<string>();
  const isInSecrets = regExpTest(/secret/iu, place.cwd);
  const isOne = (name: string, from: Place): boolean => {
    if (names.has(name)) return false;
    names.add(name);
    if ((isInSecrets || regExpTest(CAN_BE_ONE, name)) && isOneOfAnyKind(name, from)) return true;
    // `grep -rn key config/live`, where that folder is a link.
    const folder = name.slice(0, Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"), 0));
    if (folder === "" || folders.has(folder) || folders.size >= MOST_FOLDERS) return false;
    folders.add(folder);
    const last = name.slice(folder.length + 1);
    const real = lookAt(folder, from);
    if (real === undefined || real === placeOf(folder, from)) return false;
    return isOneOfAnyKind(path.join(real, last), from);
  };
  for (let from = 0; from < printed.length; ) {
    const end = printed.indexOf("\n", from + LOOKED_AT_ONCE);
    const to = end < 0 ? printed.length : end + 1;
    const text = printed.slice(from, to);
    const plain = text.includes(ESCAPE) ? text.replace(COLOURS, "") : text;
    for (const [, changed, listed, found] of plain.matchAll(IN_FRONT))
      if (
        changed === undefined
          ? isOne((listed ?? found)!.trim(), place)
          : isOne(changed.trim(), { ...place, cwd: "." })
      )
        return true;
    from = to;
    yield;
  }
  return false;
}
