/**
 * Additional pure-local read-only commands. They count ONLY when every command in the line is read-only,
 * the shell is kernel-confined (`chatShellConfined`), and the chat itself (`omega-chat`) is asking.
 * Every list is closed; no command here touches the network, host daemons, or files outside the open folder.
 */
import { regExpTest } from "../own-fields.js";
import { certainHomeSigns, homeSignAt, type CertainHomeSigns } from "./home-signs.js";
import type { Looker } from "./looking-commands.js";

export type MoreSigns = CertainHomeSigns;
export const moreSigns = certainHomeSigns;
export const homeAt = homeSignAt;

const NOTHING = /^$/u;
const OF_A_TEXT = { words: "files", needs: "pipe or file" } as const;
const LINE_OF_SED = "(?:\\d+|\\$|\\/[^/\\\\\\n]+\\/)";

/** Pure `jq` filter builtins that transform input without reading env or external files. */
const JQ_WORD =
  "add|all|and|any|contains|empty|endswith|false|first|flatten|from_entries|group_by|has|index|join|keys|last|length|map|map_values|max|max_by|min|min_by|not|null|or|reverse|select|sort|sort_by|split|startswith|to_entries|tonumber|tostring|true|type|unique|unique_by|values";
const PLAIN_FILTER = new RegExp(
  `^(?=.*\\S)(?:"[^"\\\\\\n]*"|\\.[A-Za-z_]\\w*(?!\\w)|\\.(?![A-Za-z_])|\\d|[\\s[\\]{}()|,:?+*/<>=!-]|(?:${JQ_WORD})(?![\\w:])|[A-Za-z_]\\w*(?=:))+$`,
  "u",
);

/** Checked before LOOKERS in looking-commands.ts when `folder.more` is active. */
export const MORE_LOOKERS: ReadonlyMap<string, Looker> = new Map<string, Looker>([
  [
    "date",
    { options: /^-(?:u|R|I(?:date|hours|minutes|seconds)?)$/u, first: /^\+/u, words: "none" },
  ],
  ["uptime", { options: NOTHING, words: "none" }],
  ["hostname", { options: /^-s$/u, words: "none" }],
  ["arch", { options: NOTHING, words: "none" }],
  ["nproc", { options: NOTHING, words: "none" }],
  ["groups", { options: NOTHING, words: "none" }],
  ["sw_vers", { options: /^--?(?:productName|productVersion|buildVersion)$/u, words: "none" }],
  ["ls", { options: /^(?:-[laAhtrS1dRFpGCiosg]+|--color(?:=\w+)?)$/u, words: "files" }],
  ["cat", { options: /^-[nbvetAsET]+$/u, words: "files" }],
  ["realpath", { options: NOTHING, words: "files" }],
  ["readlink", { options: /^-[fn]+$/u, words: "files" }],
  ["shasum", { options: /^-a$/u, takesValue: /^-a$/u, ...OF_A_TEXT }],
  ["sha256sum", { options: NOTHING, ...OF_A_TEXT }],
  ["md5sum", { options: NOTHING, ...OF_A_TEXT }],
  ["md5", { options: /^-q$/u, ...OF_A_TEXT }],
  ["column", { options: /^-t$/u, ...OF_A_TEXT }],
  [
    "sed",
    {
      options: /^-[nEr]+$/u,
      first: new RegExp(
        `^${LINE_OF_SED}(?:,${LINE_OF_SED})?p(?:;${LINE_OF_SED}(?:,${LINE_OF_SED})?p)*$`,
        "u",
      ),
      ...OF_A_TEXT,
    },
  ],
  [
    "awk",
    {
      options: /^-F.{0,3}$/u,
      takesValue: /^-F$/u,
      first:
        /^\s*(?:\/[^/\\\n]*\/|(?:NR|NF|\$\d+)\s*(?:==|!=|[<>]=?)\s*(?:\d+|"[^"\\\n]*"))?\s*(?:\{\s*print(?:[ ,]*(?:\$\d+|\$?NF|NR|"[^"\\\n]*"))*\s*\})?\s*$/u,
      ...OF_A_TEXT,
    },
  ],
  [
    "jq",
    {
      options: /^(?:-[rcesS]+|--(?:raw-output|compact-output|sort-keys|exit-status|slurp))$/u,
      first: PLAIN_FILTER,
      ...OF_A_TEXT,
    },
  ],
]);

/** Additional non-hidden `rg` flags (never `--hidden` or `--no-ignore`, keeping secret exclusions intact). */
export const MORE_OF_RG =
  /^(?:--(?:no-heading|line-number|ignore-case|files-with-matches|count|fixed-strings|word-regexp|smart-case)|--sort=path)$/u;

/** Metadata-only programs that `find -exec` may run on matched paths without printing file contents. */
const ABOUT_FILES: ReadonlyMap<string, RegExp> = new Map([
  ["wc", /^-[lwcm]+$/u],
  ["ls", /^-[laAhtrS1dFp]+$/u],
  ["du", /^-[shkac]+$/u],
  ["file", /^-b$/u],
  ["basename", NOTHING],
  ["dirname", NOTHING],
]);

/** Whether `find -exec` invokes one of the closed metadata-only programs above. */
export function saysAboutFiles(words: readonly string[]): boolean {
  const [program = "", ...rest] = words;
  const options = ABOUT_FILES.get(program);
  return (
    options !== undefined && rest.pop() === "{}" && rest.every((one) => regExpTest(options, one))
  );
}

/** Pure local `--version` checks (excludes toolchain shims like go/cargo/rustc/yarn/pnpm that can dispatch via project files). */
const SAY_THEIR_VERSION = /^(?:gh|docker|gcloud|jq|rg|cmake|gcc|clang|psql|sqlite3)$/u;

export function isPlainVersion(name: string, words: readonly string[]): boolean {
  return regExpTest(SAY_THEIR_VERSION, name) && words.length === 1 && words[0] === "--version";
}
