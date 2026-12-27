/**
 * A lone `/` that only stands between two parts: `cut -d / -f 2`, `tr / ' '`, `sort -t / -k 2`, `awk -F / '{print $2}'`. It is no
 * place, so it is no question. That holds only for the programs of the system, called by their bare name in a line that is read
 * to its end, and is one line: a function, an alias or another `PATH` can give such a name another meaning.
 */
import { regExpTest } from "../own-fields.js";
import { type PlainCommand, readPlainCommandLine } from "./plain-command-line.js";

/** The options of these programs whose value is a sign, a number or a list of numbers, and never a file. */
const VALUES: Readonly<Record<string, RegExp>> = {
  cut: /^-(?:[bcdf]|-(?:bytes|characters|delimiter|fields|output-delimiter))$/u,
  sort: /^-(?:[kt]|-(?:key|field-separator))$/u,
  awk: /^-F$/u,
  gawk: /^-F$/u,
  mawk: /^-F$/u,
  nawk: /^-F$/u,
};
/**
 * Only beside these. They look, and none of them changes what a name in the rest of the line means, sets a variable such as `PATH`,
 * or takes what another command writes for the names of files.
 */
const BESIDE =
  /^(?:\[|awk|basename|cat|cd|column|comm|cut|date|diff|dirname|du|echo|egrep|false|fgrep|file|find|fold|gawk|git|grep|head|join|jq|ls|mawk|nawk|nl|paste|printf|pwd|rev|rg|sed|seq|sort|stat|tac|tail|test|tr|tree|true|uniq|wc)$/u;
/** A word that the shell can make a `/` of. */
const MAY_BECOME_ONE = /[$~`]|\.\./u;

/**
 * The arguments that can be files. `tr` takes none. The options end in front of the first file, as macOS reads them: behind it `-d`
 * and what follows are files too.
 */
export function withoutSigns(program: string, args: readonly string[]): readonly string[] {
  if (program === "tr") return [];
  const takesValue = Object.hasOwn(VALUES, program) ? VALUES[program] : undefined;
  if (takesValue === undefined) return args;
  const files: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    if (args[at] === "-" || args[at] === "--" || !args[at]!.startsWith("-"))
      return [...files, ...args.slice(at)];
    if (!regExpTest(takesValue, args[at]!)) {
      files.push(args[at]!);
      continue;
    }
    // The option goes with its value: alone it would take the next word for it. A value with a path in it is no sign.
    at += 1;
    if (args[at] !== "/" && args[at]?.includes("/") === true) files.push(args[at]!);
  }
  return files;
}

/** The commands of a line in which every name means what it always means. */
function readWithUsualNames(line: string): readonly PlainCommand[] | undefined {
  // Whoever takes the words of one command after the other may read on over the end of a line.
  if (/[\r\n]/u.test(line)) return undefined;
  const commands = readPlainCommandLine(line);
  const isUsual = commands?.every(
    ({ variables, words: [program, first] }) =>
      variables.length === 0 &&
      regExpTest(BESIDE, program.text) &&
      // `printf -v PATH tools` sets a variable.
      !(program.text === "printf" && first?.text.startsWith("-") === true),
  );
  return isUsual === true ? commands : undefined;
}

/** Whether `cut`, `tr` and the like are in this line the programs that they always are. */
export const hasUsualNames = (line: string): boolean => readWithUsualNames(line) !== undefined;

/** Whether the line holds a lone `/`, and none that could be the top of the disk. */
export function slashIsOnlyASign(line: string): boolean {
  const commands = readWithUsualNames(line);
  if (commands === undefined) return false;
  let signs = 0;
  for (const { words, output } of commands) {
    const [program, ...rest] = words;
    const args = rest.map(({ text }) => text);
    const files = withoutSigns(program.text, args);
    if (files.includes("/") || output?.text === "/") return false;
    if (rest.some(({ text, quoted }) => !quoted && regExpTest(MAY_BECOME_ONE, text))) return false;
    signs += args.filter((text) => text === "/").length;
  }
  return signs > 0;
}
