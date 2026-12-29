/**
 * The name of a step for a hint about it. The model has the arguments of its calls in the conversation, and every request that
 * holds the hint is paid for: a long call is named by what identifies it, not by all it was given. A hint is also said in later
 * messages, which hold the call no longer and can go to another service: it repeats no arguments that can hold a secret.
 */
import { ownField, regExpMatchAll, regExpTest } from "./own-fields.js";
import {
  isSensitiveSecretFieldName,
  redactSecretsInJsonValue,
  redactSecretsInText,
} from "./secret-redaction.js";
import type { JsonValue, ToolCall } from "./types.js";

/** A step, or the arguments of one call, up to this length is said in full. */
const LONGEST = 300;
/** So long is what identifies a call at the most, and so many calls of one step are named. */
const LONGEST_NAME = 120;
const MOST_CALLS = 5;
/** So much of a command is searched for a secret: far more than is said of it, as a cut hides where a quoted value ends. */
const MOST_SEARCHED = 2_000;
/** Stands for the arguments. Not the arguments with a mask in them: the model would call the tool with the mask. */
const LEFT_OUT = "(left out: they can hold a secret)";

/** `NAME="two words"`. */
const SETS_A_TEXT = /(?<=^|[\s;&|(])[A-Za-z_]\w*=\$?["']/;
/** `--name value`, with a value that is no variable and no option. */
const OPTION_WITH_VALUE = /(?<=^|[\s;&|(])--?([A-Za-z][\w-]*)(?:=|[ \t]+)(?!["']?[$-])\S/g;
/** `docker login`, `sudo -S`, `passwd --stdin`, `tool <<< word`: what asks for a password, or takes it from what is piped into it. */
const TAKES_A_PASSWORD =
  /(?<=^|\s)(?:login|passwd|chpasswd|--(?:[a-z]+-)*stdin)(?=[\s;|&]|$)|\bsudo(?:\s+-\w+(?:\s+\w+)?)*?\s+-\w*S\b|<<</;

const PATHS = ["path", "filePath", "file_path", "target", "destination"];
const OTHERS = ["url", "query", "pattern", "name", "text", "prompt"];

/** `text`'s first line, cut between two words; empty when its first word is too long. */
function firstWords(text: string): string {
  const line = text
    .trimStart()
    .slice(0, LONGEST_NAME + 1)
    .split("\n", 1)[0]!;
  if (line.length <= LONGEST_NAME) return line.trimEnd();
  const words = line.slice(0, line.search(/\s\S*$/u) + 1).trimEnd();
  return words === "" ? "" : `${words} …`;
}

/** The command of a call with its words behind it, as a shell would read it, or "". */
function commandOf(args: object): string {
  const command = ownField(args as Record<string, unknown>, "command");
  if (typeof command !== "string" || command.trim() === "") return "";
  const words = ownField(args as Record<string, unknown>, "args");
  const more = Array.isArray(words) ? words.filter((word) => typeof word === "string") : [];
  return [command.trim(), ...more].join(" ");
}

/** The file a call is about, the first line of its command, or the like. */
function subjectOf(args: unknown): string {
  if (args === null || typeof args !== "object") return "";
  const given = (key: string): string => {
    const value = ownField(args as Record<string, unknown>, key);
    return typeof value === "string" ? value.trim() : "";
  };
  const path = PATHS.map(given).find((value) => value !== "");
  if (path !== undefined) return path.length <= 2 * LONGEST_NAME ? path : "";
  const command = commandOf(args);
  return firstWords(
    command !== "" ? command : (OTHERS.map(given).find((value) => value !== "") ?? ""),
  );
}

const isMasked = (text: string): boolean => redactSecretsInText(text) !== text;

/** Every text in `value`, in its order. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value === null || typeof value !== "object" ? [] : Object.values(value).flatMap(textsIn);
}

/**
 * Whether a command can hold a password that the masks do not know: a short one or one with blanks behind a name, or one that a
 * program is given to sign in with. For a mask that would be too much. A hint only says less then.
 */
function maySignIn(command: string): boolean {
  return (
    regExpTest(TAKES_A_PASSWORD, command) ||
    regExpTest(SETS_A_TEXT, command) ||
    regExpMatchAll(command, OPTION_WITH_VALUE).some(([, name]) => isSensitiveSecretFieldName(name!))
  );
}

/** Whether what a hint would say of these arguments can hold a secret, by its form, its name or its place in a command. */
function canHoldSecret(full: string, args: unknown): boolean {
  if (args === null || typeof args !== "object") return isMasked(full.slice(0, MOST_SEARCHED));
  const command = commandOf(args).slice(0, MOST_SEARCHED);
  if (isMasked(command) || maySignIn(command)) return true;
  if (full.length > LONGEST) return isMasked(subjectOf(args));
  return (
    isMasked(full) ||
    isMasked(textsIn(args).join(" ")) ||
    JSON.stringify(redactSecretsInJsonValue(args as JsonValue)) !== JSON.stringify(args)
  );
}

/**
 * `full`, the arguments of a call as text, or what identifies the call when they are longer than `most`. Of arguments that
 * can hold a secret it says only that.
 */
export function briefArguments(full: string, args: unknown, most = LONGEST): string {
  if (canHoldSecret(full, args)) return LEFT_OUT;
  if (full.length <= most) return full;
  const subject = subjectOf(args);
  return `${subject === "" ? "" : `${subject} `}(${full.length} characters)`;
}

/** `full`, the signature of a step, or a short one for the same calls when it is long or can hold a secret. */
export function briefStep(
  full: string,
  calls: readonly ToolCall[],
  argumentsOf: (args: unknown) => string,
): string {
  if (calls.length === 0) return briefArguments(full, undefined);
  if (
    full.length <= LONGEST &&
    !calls.some((call) => canHoldSecret(argumentsOf(call.arguments), call.arguments))
  )
    return full;
  const names = calls.slice(0, MOST_CALLS).map((call) => {
    const given = argumentsOf(call.arguments);
    const brief = briefArguments(given, call.arguments, LONGEST_NAME);
    return `${call.name}${brief === given ? ":" : " "}${brief}`;
  });
  const left = calls.length - names.length;
  return [...names, ...(left === 0 ? [] : [`${left} more`])].join("|");
}
