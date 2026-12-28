/**
 * What goes on after Omega is closed: files that start a program at each login or in each new terminal. The commands that do the
 * same (`crontab`, `at`, `launchctl load`) stand in far-acts.ts. A chat asks before each of them, every time, also in a trusted folder.
 */
import { homedir } from "node:os";
import path from "node:path";
import { commandsWrittenIn } from "@omega/core";
import { regExpExec, regExpReplace, regExpTest } from "../own-fields.js";
import { ownHomePatternFragment, ownUserHome } from "./home-signs.js";
import { placeOnDisk } from "./looking-commands.js";

export const GOES_ON = "this goes on after Omega is closed";
export const EVERY_TERMINAL = "this starts in every new terminal";

/** What a shell reads by itself, below the home folder. */
const SHELL_FILES =
  "\\.(?:bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zshenv|zprofile|zlogin|zlogout)(?![\\w.-])|" +
  "\\.config/(?:fish|zsh|powershell)(?![\\w.-])|\\.oh-my-zsh/custom(?![\\w.-])|" +
  "Documents/(?:Windows)?PowerShell/[\\w.]*profile\\.ps1";
/** What the computer starts at each login. */
const LOGIN_FILES =
  "\\.(?:xprofile|xinitrc|xsession)(?![\\w.-])|\\.config/(?:autostart|systemd/user|environment\\.d)(?![\\w.-])|" +
  "\\.local/share/systemd/user(?![\\w.-])|Library/LaunchAgents(?![\\w.-])|" +
  "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup";
const OWN = `${SHELL_FILES}|${LOGIN_FILES}`;
/** For everybody who uses the computer. */
const ALL =
  "/etc/(?:cron|profile(?![\\w-])|bash\\.bashrc|zshrc|zshenv|zprofile|systemd/|init\\.d/|rc\\.local|xdg/autostart)|" +
  "/var/spool/cron|/usr/lib/systemd/|/Library/Launch(?:Agents|Daemons)(?![\\w.-])";
const IN_HOME = new RegExp(`^(?:${OWN})`, "iu");
const ON_COMPUTER = new RegExp(`^(?:${ALL})`, "iu");
/** The same places as a line or a script writes them. */
const HOME = `(?:${ownHomePatternFragment()}|\\$env:USERPROFILE|%USERPROFILE%|/(?:home|Users)/[^/\\s"']+|/root)`;
const PLACE = `(?:${HOME}/(?:${OWN})|${ALL})`;
const NAMES_PLACE = new RegExp(PLACE, "iu");
const IS_PLACE = new RegExp(`^${PLACE}`, "iu");
const FOR_SHELLS = new RegExp(
  `^(?:${HOME}/(?:${SHELL_FILES})|/etc/(?:profile(?!\\.d/.*\\.service)|bash\\.bashrc|zsh))`,
  "iu",
);
/** `RC="$HOME/.zshrc"` */
const KEPT_IN = new RegExp(`(?:^|[\\s;(])([A-Za-z_]\\w*)=["']?(${PLACE})`, "giu");

/** The place as a card names it. */
const shown = (place: string): string =>
  regExpReplace(
    regExpReplace(
      place,
      new RegExp(`^(?:${ownHomePatternFragment()}|\\$env:USERPROFILE|%USERPROFILE%)`, "iu"),
      "~",
    ),
    /\/$/u,
    "",
  );
const inWords = (place: string): string =>
  `${regExpTest(FOR_SHELLS, place) ? EVERY_TERMINAL : GOES_ON} (${shown(place).slice(0, 80)})`;

/** The home folder as the account names it and as the disk does. */
const homes = (): readonly string[] => {
  const userHome = ownUserHome()?.homedir;
  const bases = [homedir(), ...(userHome !== undefined ? [userHome] : [])];
  return [...new Set(bases.flatMap((base) => [base, placeOnDisk(base) ?? base]))];
};

function byName(target: string): string | undefined {
  for (const home of homes()) {
    const own = path.relative(home, target).split(path.sep).join("/");
    if (regExpTest(IN_HOME, own)) return inWords(`~/${own}`);
  }
  return regExpTest(ON_COMPUTER, target) ? inWords(target) : undefined;
}

/** Names that many people keep as links into a folder of their own: `~/.zshrc` leads to `~/dotfiles/zshrc`. */
const OFTEN_LINKS =
  ".bashrc .bash_profile .bash_login .bash_logout .bash_aliases .profile .zshrc .zshenv .zprofile .zlogin .zlogout .config/fish .config/zsh .config/powershell .oh-my-zsh/custom .config/autostart .config/systemd/user".split(
    " ",
  );
function byLink(target: string): string | undefined {
  for (const home of homes()) {
    for (const name of OFTEN_LINKS) {
      const place = path.join(home, name);
      const real = placeOnDisk(place);
      if (real === undefined || real === place) continue;
      if (target === real || target.startsWith(`${real}${path.sep}`)) return inWords(`~/${name}`);
    }
  }
  return undefined;
}

/** Why a change to the file `target`, a real path, is asked about each time; undefined for every other file. */
export const goesOnFile = (target: string): string | undefined => byName(target) ?? byLink(target);

/** The same for a file as a tool names it: its name says it, or the place to which a link leads. */
export function goesOnFrom(root: string | undefined, file: string | undefined): string | undefined {
  if (root === undefined || file === undefined || file === "") return undefined;
  const whole = path.resolve(root, file);
  return byName(whole) ?? goesOnFile(placeOnDisk(whole) ?? whole);
}

/** Whether `text` names such a place at all: most do not and are not looked at a second time. */
export const namesGoesOnFile = (text: string): boolean => regExpTest(NAMES_PLACE, text);

/** Programs that write the last place behind them. */
const WRITES_LAST = /^(?:cp|mv|ln|install|rsync|ditto|copy|move|xcopy)$/u;

/**
 * The same for a line or the text of a script: what it writes, not what it reads or prints. The text of a here-document counts only
 * where a shell runs it, and what stands behind `bash -c` counts too. `dir`: the folder in which it runs. In the home folder a plain
 * `.zshrc` is that file.
 */
export function goesOnInText(text: string, dir?: string): string | undefined {
  const isAtHome =
    (dir !== undefined && homes().includes(placeOnDisk(dir) ?? dir)) || regExpTest(GOES_HOME, text);
  if (!namesGoesOnFile(text) && !(isAtHome && regExpTest(NAMES_OWN, text))) return undefined;
  const run = withoutHereDocuments(text);
  const found = writtenIn(run, isAtHome);
  if (found !== undefined) return found;
  for (const found of run.matchAll(BEHIND_C)) {
    // `docker run a bash -c "…"` writes in the container.
    const start = run
      .slice(0, found.index)
      .split(/[;&|\n]/u)
      .at(-1)!;
    if (regExpTest(ELSEWHERE, `${start} `)) continue;
    const behind = writtenIn(
      regExpReplace(found[2]!, /\\(["\\$`])/gu, (_whole, sign) => sign!),
      isAtHome,
    );
    if (behind !== undefined) return behind;
  }
  return undefined;
}

/** `bash -c "…"` and `eval "…"` */
const BEHIND_C =
  /(?:^|[\s;|&(])(?:(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c|eval)\s+(["'])((?:\\[\s\S]|(?!\1)[\s\S])*)\1/gu;
/** `cd`, `cd ~` and `cd "$HOME"` */
const GOES_HOME = new RegExp(
  `(?:^|[\\n;&(])\\s*cd(?:\\s+["']?${ownHomePatternFragment()}\\/?["']?)?\\s*(?=$|[\\n;&)])`,
  "u",
);
const NAMES_OWN = new RegExp(`(?<![\\w./-])(?:\\./)?(?:${OWN})`, "iu");
/** `for rc in ~/.bashrc ~/.zshrc; do` */
const IN_TURN = /(?:^|[\s;(])for\s+([A-Za-z_]\w*)\s+in\s+([^;\n]*)/gu;

function writtenIn(text: string, isAtHome: boolean): string | undefined {
  const kept = new Map([...text.matchAll(KEPT_IN)].map((found) => [found[1]!, found[2]!]));
  for (const [, name, words] of text.matchAll(IN_TURN)) {
    const place = regExpReplace(words!, /["']/gu, "")
      .split(/\s+/u)
      .find((word) => regExpTest(IS_PLACE, word));
    if (place !== undefined) kept.set(name!, place);
  }
  const placeOf = (word: string): string | undefined => {
    const plain = regExpReplace(word, /["']/gu, "");
    if (regExpTest(IS_PLACE, plain)) return plain;
    const own = regExpReplace(plain, /^\.\//u, "");
    if (isAtHome && regExpTest(IN_HOME, own)) return `~/${own}`;
    return kept.get(regExpExec(/^\$\{?(\w+)\}?/u, plain)?.[1] ?? "");
  };
  const rows = text.split("\n");
  for (const row of rows)
    for (const word of outputsOf(row)) {
      const place = placeOf(word);
      if (place !== undefined) return inWords(place);
    }
  const read = commandsWrittenIn(text);
  const commands = read.unread
    ? rows.flatMap((row) => commandsWrittenIn(row).commands)
    : read.commands;
  for (const command of commands) {
    const words = command.split(/\s+/u);
    const program = path.posix.basename(words[0] ?? "").toLowerCase();
    const plain = words.slice(1).filter((word) => !word.startsWith("-"));
    const isEditedInPlace =
      program === "sed" && words.some((word) => regExpTest(/^(?:-[a-zA-Z]*i|--in-place)/u, word));
    const written =
      program === "tee" || program === "sponge" || isEditedInPlace
        ? plain
        : regExpTest(WRITES_LAST, program)
          ? plain.slice(-1)
          : [];
    const place = written.map(placeOf).find((one) => one !== undefined);
    if (place !== undefined) return inWords(place);
  }
  return undefined;
}

/** `cat > a.md <<EOF`: the word that ends the text. `<<<` is no here-document. */
const HERE = /(?<!<)<<(?!<)(-?)\s*(?:"([^"\n]+)"|'([^'\n]+)'|\\?([\w.-]+))/gu;
/** These run the text that they get, unless it goes into a container or to another computer. */
const RUNS_IT = /(?:^|[\s;|&(])(?:\S*\/)?(?:ba|z|da|k)?sh(?=[\s;|&<)]|$)/u;
const ELSEWHERE = /(?:^|[\s;|&(])(?:docker|podman|nerdctl|kubectl|ssh)\s/u;

/** A text without the rows that are only text: what a here-document prints or writes to a file. */
function withoutHereDocuments(text: string): string {
  if (!text.includes("<<")) return text;
  const kept: string[] = [];
  const ends: { readonly word: string; readonly isIndented: boolean; readonly isRun: boolean }[] =
    [];
  for (const row of text.split("\n")) {
    const open = ends[0];
    if (open !== undefined) {
      if ((open.isIndented ? regExpReplace(row, /^\t+/u, "") : row).trimEnd() === open.word)
        ends.shift();
      else if (open.isRun) kept.push(row);
      continue;
    }
    kept.push(row);
    const isRun = regExpTest(RUNS_IT, row) && !regExpTest(ELSEWHERE, row);
    for (const found of row.matchAll(HERE))
      ends.push({
        word: found[2] ?? found[3] ?? found[4]!,
        isIndented: found[1] === "-",
        isRun,
      });
  }
  // An end that never comes: the text was no here-document, such as `1 << 2` in another language.
  return ends.length > 0 ? text : kept.join("\n");
}

/** The words behind each `>` and `>>` of a row that stands outside quotes and in front of a comment. */
function outputsOf(row: string): readonly string[] {
  const found: string[] = [];
  let quote = "";
  for (let at = 0; at < row.length; at += 1) {
    const sign = row[at]!;
    if (quote !== "") {
      if (sign === "\\" && quote === '"') at += 1;
      else if (sign === quote) quote = "";
    } else if (sign === "\\") at += 1;
    else if (sign === '"' || sign === "'") quote = sign;
    else if (sign === "#" && (at === 0 || regExpTest(/\s/u, row[at - 1]!))) break;
    else if (sign === ">") {
      const word = regExpExec(/^>{1,2}\|?\s*((?:"[^"]*"|'[^']*'|[^\s"';|&<>()])+)/u, row.slice(at));
      if (word === null) continue;
      found.push(word[1]!);
      at += word[0].length - 1;
    }
  }
  return found;
}
