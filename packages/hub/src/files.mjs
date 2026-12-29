/**
 * @module @omega/hub/files
 *
 * The files of an entry: the walk, the folder rules (R3), `.env.example` (R4), the self-contained
 * import rule (R5), key documentation and secret scan (R6), and the digest the catalog and the lock
 * record. Nothing here runs entry code.
 */

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CODE_EXTENSIONS, ENV_EXAMPLE_FILE, IMAGE_EXTENSIONS, LIMITS, MANIFEST_FILE, TEXT_EXTENSIONS, finding, isObject } from "./schema.mjs";

/** A name as a disk takes it that does not tell capital and small letters apart, or leaves out signs that nobody sees. */
const onAnyDisk = (name) => name.normalize("NFC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toUpperCase().toLowerCase().replace(/[. ]+$/, "");

/**
 * Every file below `root`, sorted: `{ files: [{ rel, abs, bytes }], symlinks: [rel], nodeModules: [rel] }`.
 * Symlinks are reported, never followed. Left out are the run output at the top (`.omega`, which hub/.gitignore keeps out
 * of the entry too) and the file that macOS writes into every folder.
 */
export function walk(root) {
  const files = [];
  const symlinks = [];
  const nodeModules = [];
  const visit = (relative) => {
    const absolute = path.join(root, relative);
    for (const name of readdirSync(absolute).sort()) {
      const rel = relative ? `${relative}/${name}` : name;
      const abs = path.join(root, rel);
      const stat = lstatSync(abs);
      if (name === ".DS_Store" && stat.isFile()) continue;
      if (stat.isSymbolicLink()) symlinks.push(rel);
      else if (stat.isDirectory()) {
        if (rel === ".omega") continue;
        if (onAnyDisk(name) === "node_modules") nodeModules.push(rel);
        else visit(rel);
      } else if (stat.isFile()) files.push({ rel, abs, bytes: stat.size });
    }
  };
  if (existsSync(root)) visit("");
  return { files, symlinks, nodeModules };
}

const extensionOf = (rel) => {
  const base = path.posix.basename(rel);
  if (base === ".env.example" || base === ".gitignore") return base.slice(base.lastIndexOf("."));
  return path.posix.extname(base).toLowerCase();
};
export const isCode = (rel) => CODE_EXTENSIONS.includes(extensionOf(rel));
export const isImage = (rel) => IMAGE_EXTENSIONS.includes(extensionOf(rel));
export const isText = (rel) => TEXT_EXTENSIONS.includes(extensionOf(rel)) || rel === "LICENSE";

/** The language label the catalog and the site use for a file. */
export function langOf(rel) {
  const ext = extensionOf(rel);
  const map = { ".ts": "ts", ".mts": "ts", ".tsx": "tsx", ".mjs": "js", ".js": "js", ".json": "json", ".md": "md", ".txt": "text", ".csv": "csv", ".html": "html", ".css": "css", ".svg": "svg", ".cast": "cast", ".yml": "yaml", ".yaml": "yaml", ".png": "png", ".jpg": "jpg", ".jpeg": "jpg" };
  return map[ext] ?? "text";
}

/** The file `run.keyless` starts: the first argument after `node` that names a code file. */
export function runEntryFile(argv) {
  if (!Array.isArray(argv)) return null;
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--import" || arg === "--require" || arg === "-r" || arg === "--env-file") {
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return CODE_EXTENSIONS.some((ext) => arg.endsWith(ext)) ? arg.replace(/^\.\//, "") : null;
  }
  return null;
}

/** The folder a walk was made of (its first file's absolute path minus its relative path). */
function entryDirOf(walked, where) {
  const first = walked.files[0];
  return first ? first.abs.slice(0, first.abs.length - first.rel.length) : where;
}

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const SHORT_SCOPE = "@omega/";
/** With one of these npm installs packages that nobody reads in the entry. */
const STEERS = ["overrides", "resolutions", "workspaces", "bundleDependencies", "bundledDependencies", "pnpm", "packageManager", "devEngines"];
/** The names an entry's scripts may have, as on the Hub. A package manager starts some others by itself when it installs. */
const SCRIPTS = ["build", "dev", "format", "lint", "start", "test", "typecheck"];
/** What decides about the packages beside package.json, by names in small letters: a file system may not tell them apart. */
const LOCK_FILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]);
const MANAGER_FILES = new Set([".npmrc", ".yarnrc", ".yarnrc.yml", "pnpm-workspace.yaml", ".pnpmfile.cjs", ".pnpmfile.mjs", "pnpmfile.js", "package.yaml", "package.json5", "bunfig.toml"]);

/** `ship.libraries` of release/distribution.json, without the scope (rules.test.mjs compares the two). */
const PUBLISHED = new Set((
  "memory core sdk studio-protocol studio-ui agent-harness bench browser-tools-provider code-worker-adapter " +
  "gateway model-provider-adapter model-chat-provider model-response-provider realtime-adapter " +
  "realtime-room-provider realtime-web-provider realtime-telephony-provider robotics-adapter " +
  "robotics-ros2-provider sandbox-hosted-provider workflow-runtime-adapter workflow-local-provider " +
  "workflow-graph-provider studio-adapter-omega-agents langchain-adapter computer-use-provider hub " +
  "bridge-runtime-node studio-adapter-bridge studio agent-server"
).split(" "));

/**
 * R3: what a package.json asks npm for beside Omega's packages, and those of Omega by their short names alone, each with
 * what to do. npm has them under their published names, and what it has under a short name is somebody else's.
 */
function strangePackages(pkg) {
  const out = [];
  for (const field of DEPENDENCY_FIELDS) {
    const asked = pkg?.[field];
    if (asked === undefined) continue;
    // npm takes the places of any other value as names: "devDependencies": "1" installs the package named "0".
    if (!isObject(asked)) {
      out.push([`${field} in package.json is no list of names and versions`, `write { "<name>": "<version>" }, or remove ${field}`]);
      continue;
    }
    for (const [name, spec] of Object.entries(asked)) {
      const asks = `${field} in package.json asks for ${JSON.stringify(name)}`;
      const short = name.slice(SHORT_SCOPE.length);
      if (!name.startsWith(SHORT_SCOPE)) out.push([`${asks}, and an entry imports only node:* built-ins and Omega's packages`, `remove ${JSON.stringify(name)}`]);
      else if (!PUBLISHED.has(short)) out.push([`${asks}, which npm does not have from Omega`, "remove it: Omega does not publish this package"]);
      else if (typeof spec !== "string" || !spec.startsWith(`npm:@future-agi/omega-${short}@`)) {
        out.push([`${asks}, and npm has a package of somebody else under this name`, `"${name}": "npm:@future-agi/omega-${short}@^1"`]);
      }
    }
  }
  return out;
}

/** R3: the scripts of a package.json, as one message with what to do. */
function otherScripts(scripts) {
  if (scripts === undefined) return [];
  if (!isObject(scripts)) return [["scripts in package.json is no list of names and commands", 'write { "test": "node --test" }, or remove scripts']];
  const others = Object.keys(scripts).filter((name) => !SCRIPTS.includes(name));
  if (!others.length) return [];
  const named = others.slice(0, 5).map((name) => JSON.stringify(name.slice(0, 40))).join(", ") + (others.length > 5 ? ` and ${others.length - 5} more` : "");
  return [[`scripts in package.json names ${named}; an entry's scripts are called ${SCRIPTS.join(", ")}`, "remove it, or give it one of these names"]];
}

/** A key that stands twice at one level of this JSON text, or null. Package managers do not agree which one counts. */
function repeatedKey(text) {
  const open = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],]/g)) {
    const level = open.at(-1);
    if (token === "{") open.push({ keys: new Set(), next: true });
    else if (token === "[") open.push({ next: false });
    else if (token === "}" || token === "]") open.pop();
    else if (token === ",") level.next = Boolean(level.keys);
    else if (level?.next) {
      const key = JSON.parse(token);
      if (level.keys.has(key)) return key;
      level.keys.add(key);
      level.next = false;
    }
  }
  return null;
}

/** R3: what npm would do with a package.json beside what a review shows, as messages with what to do. */
function packageProblems(pkg, text) {
  const twice = repeatedKey(text);
  return [
    ...(twice === null ? [] : [[`${JSON.stringify(twice.slice(0, 40))} stands twice at one level of package.json`, "keep one of them"]]),
    ...(isObject(pkg) && Object.hasOwn(pkg, "__proto__") ? [["__proto__ is no field of package.json", "remove __proto__"]] : []),
    ...(pkg?.bin === undefined && pkg?.directories?.bin === undefined ? [] : [["bin in package.json gives commands of its own, and an entry is started by run.keyless", "remove bin"]]),
    ...strangePackages(pkg),
    ...STEERS.filter((field) => pkg?.[field] !== undefined).map((field) => [`${field} in package.json changes which packages npm installs`, `remove ${field}`]),
    ...otherScripts(pkg?.scripts)
  ];
}

const DOT_FILES = new Set([ENV_EXAMPLE_FILE, ".gitignore"]);
const TOP_SETTINGS = new Set([MANIFEST_FILE, "package.json"]);
const SETTINGS_EXTENSIONS = new Set([".json", ".yml", ".yaml"]);

/**
 * A name that Windows takes for another one: a part of a file (data:x.md), its short name (VSCODE~1), a dot or blank at the
 * end, which it leaves out, and a device. source-folder.test.mjs compares the devices with those of ODD_ON_WINDOWS in the
 * command line: this package runs without a build.
 */
const ODD_ON_WINDOWS = /:|~\d|[. ]$|^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]|conin\$|conout\$)(?:[. ]|$)/iu;

/**
 * R3: a file that begins with a dot, or stands in a folder that does. Editors, agents and package managers read such files
 * by themselves, so no entry has one beside DOT_FILES, wherever it comes from. The same for ODD_ON_WINDOWS. Returns
 * `[message, fix]`, or null.
 */
export function oddName(rel) {
  const parts = rel.split("/");
  const base = parts.at(-1);
  if (parts.some((part) => ODD_ON_WINDOWS.test(part))) return [`${rel} has a name that Windows takes for another file or for a device`, 'give it a name without ":", without "~" and a number, with no dot or blank at the end, and not such as con, aux or nul'];
  if (!parts.some((part) => onAnyDisk(part).startsWith(".") && !(part === base && DOT_FILES.has(base)))) return null;
  return [`${rel} has a name that begins with a dot; in an entry only ${[...DOT_FILES].join(" and ")} have one`, "give it a name without the dot, or delete it"];
}

/**
 * R3: whether a new version of an entry may hold this file, by its kind: there is one package.json, and data does not stand
 * where the settings are. A `source` folder has no manifest: the one that was checked stands in the entry folder. Returns
 * `[message, fix]`, or null.
 */
function strangeKind(rel, source) {
  const parts = rel.split("/");
  const base = parts.at(-1);
  if (source && rel.toLowerCase() === MANIFEST_FILE) return [`${rel} is a second manifest; an entry has one, in its own folder`, "delete it"];
  if (rel !== "package.json" && (onAnyDisk(base) === "package.json" || (parts.length > 1 && /^package\./.test(onAnyDisk(base))))) {
    return [`${rel} stands beside the entry's own package.json; an entry has one, at its top`, "give it another name, or delete it"];
  }
  if (parts.length === 1 && isCode(rel) && /\.(?:config|conf|workspace)\.[^.]+$/i.test(base)) {
    return [`${rel} holds settings as code, and a tool of that name runs it by itself`, "delete it, or give it another name"];
  }
  if (parts.length === 1 && SETTINGS_EXTENSIONS.has(extensionOf(rel)) && !TOP_SETTINGS.has(rel)) {
    return [`${rel} stands where tools look for their settings; at the top of an entry only ${[...TOP_SETTINGS].join(" and ")} do`, `put it into a folder, such as data/${rel}`];
  }
  return null;
}

/** Files that agents read by themselves and follow, as findings that refuse nothing. A skill pack has its own SKILL.md files. */
export function agentTexts(manifest, walked, where) {
  const pack = typeof manifest.install?.skillpack === "string" ? path.posix.join(manifest.install.skillpack, "/") : null;
  return walked.files
    .filter((file) => {
      const [, name] = /^(agents?|claude|gemini|skill)(?:\.[a-z]+)*\.md$/i.exec(path.posix.basename(file.rel)) ?? [];
      return name && !(name.toLowerCase() === "skill" && pack !== null && (pack === "./" || file.rel.startsWith(pack)));
    })
    .map((file) => finding("R3", `${where}/${file.rel}`, `agents that work in this folder read ${file.rel} by themselves and follow it`, "say in the README what it tells them, or give it another name"));
}

/** Code that no other file of the entry names, as findings that refuse nothing: a reader cannot tell what it is for. */
export function unnamedCode(walked, where) {
  const texts = new Map(walked.files.filter((file) => isText(file.rel) && file.bytes <= LIMITS.textBytes).map((file) => [file.rel, readFileSync(file.abs, "utf8")]));
  return walked.files
    .filter((file) => {
      if (!isCode(file.rel)) return false;
      const base = path.posix.basename(file.rel);
      // TypeScript imports lib.ts as "./lib.js".
      const names = [base, base.replace(/\.[a-z]+$/, ".js")].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      const named = new RegExp(`(?<![\\w.-])(?:${names.join("|")})(?![\\w-])`);
      return ![...texts].some(([rel, text]) => rel !== file.rel && named.test(text));
    })
    .map((file) => finding("R3", `${where}/${file.rel}`, `no other file of the entry names ${file.rel}, so a reader cannot tell what it is for`, "say in the README what it is for, or delete it"));
}

const lineCount = (text) => (text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0));

/**
 * R3: what the entry folder holds. `walked` is walk(entryDir); paths in findings are prefixed by `where`. A `published`
 * entry stays as it is but for names that begin with a dot: the rest about the kinds of files is for new versions.
 */
export function checkFolder(manifest, walked, where, entryDir, published = false) {
  const out = [];
  const fail = (message, fix, file = where) => out.push(finding("R3", file, message, fix));
  const present = new Set(walked.files.map((file) => file.rel));
  const runFile = runEntryFile(manifest.run?.keyless);
  if (Array.isArray(manifest.run?.keyless) && !runFile) fail("`run.keyless` names no .ts or .mjs file to start", '["node", "--import", "tsx", "main.ts"]');
  else if (runFile && !present.has(runFile)) fail(`\`run.keyless\` starts ${runFile}, which is not in the entry`, `add ${runFile}`);
  if (typeof manifest.test === "string" && !present.has(manifest.test)) fail(`\`test\` names ${manifest.test}, which is not in the entry`, `add ${manifest.test}`);
  if (!present.has("package.json")) fail("package.json is missing", 'add { "private": true, "type": "module" } so the entry runs as ES modules wherever it is copied');
  else {
    const text = readFileSync(path.join(entryDirOf(walked, where), "package.json"), "utf8");
    let pkg;
    try {
      pkg = JSON.parse(text);
    } catch {
      pkg = undefined;
    }
    if (pkg?.type !== "module") fail('package.json must set "type": "module"', 'add "type": "module"');
    if (pkg !== undefined) for (const [message, fix] of packageProblems(pkg, text)) fail(message, fix, `${where}/package.json`);
  }
  const cast = manifest.demo?.cast;
  if (typeof cast === "string" && !present.has(cast)) fail(`${cast} is missing`, `omega hub check ${manifest.id ?? "<id>"} --record`);
  out.push(...checkFiles(walked, where, { published }));
  for (const rel of [manifest.install?.plugin, manifest.install?.skillpack].filter((value) => typeof value === "string")) {
    const base = entryDir ?? "";
    if (!existsSync(path.join(base, rel))) fail(`\`install\` names ${rel}, which does not exist`, "point it at the folder to install");
  }
  return out;
}

/** The limits of a `source` folder: its texts are written for Omega's own repository. Code has those of an entry. */
export const SOURCE_LIMITS = { ...LIMITS, totalBytes: 2 * 1024 * 1024, textBytes: 1024 * 1024 };

/**
 * R3: each file by itself, and all together, in an entry folder or in the `source` folder that is copied in its place. `top`:
 * also what the package.json at the top asks for, which checkFolder says itself.
 */
export function checkFiles(walked, where, { published = false, source = false, top = source } = {}) {
  const out = [];
  const limits = source ? SOURCE_LIMITS : LIMITS;
  const fail = (message, fix, file = where) => out.push(finding("R3", file, message, fix));
  for (const rel of walked.symlinks) fail(`${rel} is a symlink`, "copy the file in instead", `${where}/${rel}`);
  for (const rel of walked.nodeModules) fail(`${rel} is a node_modules folder`, "delete it; entries import only node:* built-ins and shipped Omega packages", `${where}/${rel}`);
  let total = 0;
  const secrets = new Set();
  for (const file of walked.files) {
    total += file.bytes;
    const base = path.posix.basename(file.rel);
    const at = `${where}/${file.rel}`;
    const known = onAnyDisk(base);
    if (LOCK_FILES.has(known) || MANAGER_FILES.has(known)) {
      const kind = LOCK_FILES.has(known) ? "is a lock file" : "has settings of a package manager";
      fail(`${file.rel} ${kind}: it decides which packages are installed, and nobody reads that in a review`, "delete it", at);
      continue;
    }
    // An entry that is out already is held to the names it was published by.
    const secret = published ? (/^\.env(?:\..*)?$/.test(base) && base !== ENV_EXAMPLE_FILE ? file.rel : null) : secretPath(file.rel);
    if (secret !== null) {
      if (!secrets.has(secret)) fail(`${secret} may hold real values`, `delete it; list names only in ${ENV_EXAMPLE_FILE}`, `${where}/${secret}`);
      secrets.add(secret);
      continue;
    }
    const strange = oddName(file.rel) ?? (published ? null : strangeKind(file.rel, source));
    if (strange) {
      fail(strange[0], strange[1], at);
      continue;
    }
    if (known === "package.json" && (top || file.rel !== "package.json")) {
      try {
        const text = readFileSync(file.abs, "utf8");
        for (const [message, fix] of packageProblems(JSON.parse(text), text)) fail(message, fix, at);
      } catch {
        fail(`${file.rel} is not valid JSON`, "fix it or delete it", at);
      }
    }
    if (base === ENV_EXAMPLE_FILE && file.rel !== ENV_EXAMPLE_FILE) {
      for (const name of parseEnvExample(readFileSync(file.abs, "utf8")).valued) fail(`${name} has a value in ${file.rel}`, `leave it empty: ${name}=`, at);
    }
    if (isImage(file.rel) && file.bytes > LIMITS.imageBytes) fail(`${file.rel} is ${file.bytes} bytes; images are at most ${LIMITS.imageBytes}`, "shrink the image", at);
    else if (!isImage(file.rel) && !isText(file.rel)) fail(`${file.rel} is not a text file or a png, jpg or svg image`, "keep code, data and docs as text", at);
    else if (isText(file.rel) && file.bytes > (isCode(file.rel) ? LIMITS : limits).textBytes) fail(`${file.rel} is ${file.bytes} bytes; text files are at most ${(isCode(file.rel) ? LIMITS : limits).textBytes}`, "split it or trim it", at);
    if (isCode(file.rel)) {
      const lines = lineCount(readFileSync(file.abs, "utf8"));
      if (lines > LIMITS.codeLines) fail(`${file.rel} has ${lines} lines; code files have at most ${LIMITS.codeLines}`, "split it into modules", at);
    }
  }
  if (walked.files.length > LIMITS.files) fail(`the entry has ${walked.files.length} files; at most ${LIMITS.files}`, "remove files the entry does not need");
  if (total > limits.totalBytes) fail(`the entry has ${total} bytes; at most ${limits.totalBytes}`, "remove large data files");
  return out;
}

/** The names a `.env.example` lists, and any line that sets a value. */
export function parseEnvExample(text) {
  const names = [];
  const valued = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!match) continue;
    names.push(match[1]);
    const value = match[2].trim().replace(/^["']|["']$/g, "");
    if (value !== "") valued.push(match[1]);
  }
  return { names, valued };
}

/** R4: `.env.example` lists exactly the documented keys, with empty values. */
export function checkEnvExample(manifest, entryDir, where) {
  const out = [];
  const envPath = path.join(entryDir, ENV_EXAMPLE_FILE);
  const live = Array.isArray(manifest.models?.live) ? manifest.models.live : [];
  const documented = (Array.isArray(manifest.keys) ? manifest.keys : []).filter(isObject).map((key) => key.name).sort();
  const file = `${where}/${ENV_EXAMPLE_FILE}`;
  if (!existsSync(envPath)) {
    if (live.length > 0) out.push(finding("R4", file, `${ENV_EXAMPLE_FILE} is missing`, `add one NAME= line per key: ${documented.join(", ")}`));
    return out;
  }
  const parsed = parseEnvExample(readFileSync(envPath, "utf8"));
  for (const name of parsed.valued) out.push(finding("R4", file, `${name} has a value`, `leave it empty: ${name}=`));
  const listed = [...new Set(parsed.names)].sort();
  if (listed.join(",") !== documented.join(",")) {
    out.push(finding("R4", file, `lists ${listed.join(", ") || "nothing"} but \`keys\` documents ${documented.join(", ") || "nothing"}`, "list exactly the names in `keys`"));
  }
  return out;
}

const IMPORT_PATTERNS = [
  /\bimport\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g,
  /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s+from\s+["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\bnew\s+URL\s*\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g
];

/** Every module specifier a source file names: static, dynamic and `new URL(..., import.meta.url)`. */
export function specifiersOf(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const out = [];
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of code.matchAll(pattern)) out.push(match[1]);
  }
  return out;
}

/** The workspace package a bare Omega specifier names, with its subpath (`@omega/core/testing`). */
const omegaSpecifier = (specifier) => (/^@omega\/[a-z0-9-]+(?:\/[A-Za-z0-9._/-]+)?$/.test(specifier) ? specifier : null);

/**
 * R5: every relative import stays inside `root`; bare imports are `node:*` built-ins or shipped Omega
 * packages. Returns `{ findings, imports }`, `imports` being the sorted Omega specifiers the code uses.
 */
export function checkSelfContained(walked, root, where) {
  const findings = [];
  const imports = new Set();
  for (const file of walked.files) {
    if (!isCode(file.rel)) continue;
    const at = `${where}/${file.rel}`;
    for (const specifier of specifiersOf(readFileSync(file.abs, "utf8"))) {
      if (specifier.startsWith("node:")) continue;
      const omega = omegaSpecifier(specifier);
      if (omega) {
        imports.add(omega);
        continue;
      }
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        const target = path.resolve(path.dirname(file.abs), specifier);
        const relative = path.relative(root, target);
        if (relative.startsWith("..") || path.isAbsolute(relative) || specifier.startsWith("/")) {
          findings.push(finding("R5", at, `imports ${specifier}, which is outside the entry`, "copy what you need into the entry folder"));
        } else if (relative.split(path.sep).some((part) => part === ".omega" || part === ".DS_Store")) {
          findings.push(finding("R5", at, `imports ${specifier}, which is no file of the entry: the check and the copy leave it out`, "put the code beside the others, under a name without the dot"));
        }
        continue;
      }
      findings.push(finding("R5", at, `imports ${specifier}; entries import only node:* built-ins and shipped Omega packages`, "use a node: built-in or a shipped Omega package, or copy the code in"));
    }
  }
  return { findings, imports: [...imports].sort() };
}

const HOME_PATH = "a personal home path";
/**
 * Values that look like credentials. Names (OPENAI_API_KEY) are fine; values never belong in an entry.
 * @type {[string, RegExp][]}
 */
export const SECRET_PATTERNS = [
  ["an OpenAI or Anthropic key", /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}/],
  ["an AWS access key id", /\bAKIA[0-9A-Z]{16}\b/],
  ["a GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["a private key", new RegExp("-----BEGIN [A-Z ]*" + "PRIVATE KEY-----")],
  [HOME_PATH, new RegExp("(?:/" + "Users/|/home/)[A-Za-z0-9._-]+/")]
];

/**
 * The folders, file names and text shapes that `omega deploy` takes for secrets (packages/agent-server/src/deploy/bundle.ts
 * and secret-shapes.ts). This package has no dependencies, so the list stands here too: test/secret-rules.test.mjs compares
 * it with the rules that both bundlers follow, as recorded in sdks/python/omega_client/tests/bundle-vectors.json.
 */
const SECRET_FOLDERS = new Set(["secrets",".secrets",".ssh",".aws",".kube"]);
const SECRET_FILES = new Set([
  ".env", ".envrc", ".dev.vars", ".npmrc", ".netrc", ".pypirc", ".htpasswd", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
  "credentials.json", "token.json", "secrets.json", "secrets.yaml", "secrets.yml", "kubeconfig", "kubeconfig.yaml", "kubeconfig.yml"
]);
const SECRET_NAMES = [
  /^\.env\.(?!example$)/i,
  /^\.dev\.vars\./i,
  /^credentials[^/]*\.json$/i,
  /(?:^|[-_.])service[-_]?account(?:[-_.].*)?\.json$/i,
  /\.tfstate(?:\.backup)?$/i,
  /\.tfvars(?:\.json)?$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/i
];

/** The part of a path that is named like a secret: its first such folder (`config/secrets/`), else the file; or null. */
export function secretPath(rel) {
  const parts = rel.split("/");
  const folder = parts.slice(0, -1).findIndex((part) => SECRET_FOLDERS.has(part));
  if (folder >= 0) return `${parts.slice(0, folder + 1).join("/")}/`;
  const name = parts.at(-1);
  return SECRET_FILES.has(name.toLowerCase()) || SECRET_NAMES.some((pattern) => pattern.test(name)) ? rel : null;
}

/** What a manual or a template writes in the place of a key. */
const STAND_IN =
  "(?![A-Za-z0-9_-]{0,200}(?:your|YOUR|Your|here|HERE|fake|FAKE|test|TEST|demo|DEMO|dummy|DUMMY|sample|SAMPLE|example|EXAMPLE|xxxxx|XXXXX|aaaaaa|AAAAAA|000000|111111|123456|abcdef|ABCDEF|change|CHANGE|replace|REPLACE|insert|INSERT|placeholder|PLACEHOLDER))";

/**
 * How the keys of the services begin that Omega knows, and what a whole one looks like; `true` for one with letters before it.
 * @type {[string, string, true?][]}
 */
const KEY_SHAPES = [
  ["sk-ant-", String.raw`sk-ant-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["sk-proj-", String.raw`sk-proj-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["sk-svcacct-", String.raw`sk-svcacct-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["sk-admin-", String.raw`sk-admin-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["sk-or-", String.raw`sk-or-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["sk-lf-", String.raw`sk-lf-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["lsv2_", String.raw`lsv2_(?:pt|sk)_[0-9a-f]{32}_[0-9a-f]{10}(?![A-Za-z0-9])`],
  ["pplx-", String.raw`pplx-[A-Za-z0-9]{48}(?![A-Za-z0-9])`],
  ["nvapi-", String.raw`nvapi-[A-Za-z0-9_-]{60,}`],
  ["csk-", String.raw`csk-[a-z0-9]{48}(?![A-Za-z0-9])`],
  ["r8_", String.raw`r8_[A-Za-z0-9]{37}(?![A-Za-z0-9])`],
  ["jina_", String.raw`jina_[A-Za-z0-9_-]{60,}`],
  ["llx-", String.raw`llx-[A-Za-z0-9]{48}(?![A-Za-z0-9])`],
  ["glpat-", String.raw`glpat-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["gldt-", String.raw`gldt-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["glrt-", String.raw`glrt-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["glptt-", String.raw`glptt-[0-9a-f]{40}(?![A-Za-z0-9])`],
  ["glcbt-", String.raw`glcbt-[A-Za-z0-9]{1,5}_[A-Za-z0-9_-]{20}(?![A-Za-z0-9])`],
  ["gloas-", String.raw`gloas-[A-Za-z0-9_-]{64}(?![A-Za-z0-9])`],
  ["npm_", String.raw`npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])`],
  ["pypi-AgEIcHlwaS5vcmc", String.raw`pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}`],
  ["pypi-AgENdGVzdC5weXBpLm9yZw", String.raw`pypi-AgENdGVzdC5weXBpLm9yZw[A-Za-z0-9_-]{50,}`],
  ["dckr_", String.raw`dckr_(?:pat|oat)_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{27,}`],
  [".atlasv1.", String.raw`[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9_-]{60,}`, true],
  ["HRKU-AA", String.raw`HRKU-AA[A-Za-z0-9_-]{58,}`],
  ["fo1_", String.raw`fo1_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{43,}`],
  ["fm1a_", String.raw`fm1a_[A-Za-z0-9+/]{100,}={0,3}`],
  ["fm1r_", String.raw`fm1r_[A-Za-z0-9+/]{100,}={0,3}`],
  ["fm2_", String.raw`fm2_[A-Za-z0-9+/]{100,}={0,3}`],
  ["dop_v1_", String.raw`dop_v1_[0-9a-f]{64}(?![A-Za-z0-9])`],
  ["doo_v1_", String.raw`doo_v1_[0-9a-f]{64}(?![A-Za-z0-9])`],
  ["dor_v1_", String.raw`dor_v1_[0-9a-f]{64}(?![A-Za-z0-9])`],
  ["hvs.", String.raw`hvs\.(?:[A-Za-z0-9]{24}(?![A-Za-z0-9_(-])|[A-Za-z0-9_-]{90,})`],
  ["hvb.", String.raw`hvb\.[A-Za-z0-9_-]{130,}`],
  ["dp.", String.raw`dp\.(?:pt|ct|sa|scim|audit|st(?:\.[a-z0-9_-]{2,35})?)\.[A-Za-z0-9]{40,}(?![A-Za-z0-9])`],
  ["tskey-", String.raw`tskey-[a-z]+-[A-Za-z0-9]{10,}-[A-Za-z0-9]{20,}(?![A-Za-z0-9])`],
  ["AGE-SECRET-KEY-1", String.raw`AGE-SECRET-KEY-1[0-9A-Z]{58}(?![A-Za-z0-9])`],
  ["ops_eyJ", String.raw`ops_eyJ[A-Za-z0-9+/]{100,}={0,2}`],
  ["GOCSPX-", String.raw`GOCSPX-[A-Za-z0-9_-]{28}(?![A-Za-z0-9])`],
  ["ya29.", String.raw`ya29\.(?:[a-z]\.)?[A-Za-z0-9_-]{60,}`],
  ["AQ.", String.raw`AQ\.(?=[A-Za-z_-]{0,40}[0-9])[A-Za-z0-9_-]{40,}`],
  ["lin_", String.raw`lin_(?:api|oauth)_[A-Za-z0-9]{40,}(?![A-Za-z0-9])`],
  ["ntn_", String.raw`ntn_[A-Za-z0-9]{46}(?![A-Za-z0-9])`],
  ["ATATT3", String.raw`ATATT3[A-Za-z0-9_-]{100,}(?:=[0-9A-F]{8})?`],
  ["ATCTT3", String.raw`ATCTT3[A-Za-z0-9_-]{60,}(?:=[0-9A-F]{8})?`],
  ["apify_api_", String.raw`apify_api_[A-Za-z0-9]{36}(?![A-Za-z0-9])`],
  ["xoxe-", String.raw`xoxe-[0-9]-[A-Za-z0-9-]{100,}`],
  ["xapp-", String.raw`xapp-[0-9]-[A-Z0-9]{9,}-[0-9]{9,}-[0-9a-f]{64}(?![A-Za-z0-9])`],
  ["figd_", String.raw`figd_[A-Za-z0-9_-]{40,}`],
  ["PMAK-", String.raw`PMAK-[0-9a-f]{24}-[0-9a-f]{34}(?![A-Za-z0-9])`],
  ["shp", String.raw`shp(?:at|ca|pa|ss|ua)_[0-9a-f]{32}(?![A-Za-z0-9])`],
  ["sq0csp-", String.raw`sq0csp-[A-Za-z0-9_-]{43,}`],
  ["SG.", String.raw`SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9])`],
  ["sbp_", String.raw`sbp_[0-9a-f]{40}(?![A-Za-z0-9])`],
  ["sb_secret_", String.raw`(?!\w{10}N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz)sb_secret_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{28,}`],
  ["phx_", String.raw`phx_[A-Za-z0-9]{43,}(?![A-Za-z0-9])`],
  ["sntrys_eyJ", String.raw`sntrys_eyJ[A-Za-z0-9+/=_-]{60,}`],
  ["sntryu_", String.raw`sntryu_[0-9a-f]{64}(?![A-Za-z0-9])`],
  ["glsa_", String.raw`glsa_[A-Za-z0-9]{32}_[0-9a-f]{8}(?![A-Za-z0-9])`],
  ["glc_eyJ", String.raw`glc_eyJ[A-Za-z0-9+/]{40,}={0,2}`],
  ["fw_", String.raw`(?=[A-Za-z_]{1,80}[0-9])fw_(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{20,}(?![A-Za-z0-9_])`],
  ["tgp_v1_", String.raw`tgp_v1_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{20,}`],
  ["ABSKQmVkcm9ja0FQSUtleS", String.raw`ABSKQmVkcm9ja0FQSUtleS[A-Za-z0-9+/]{40,}={0,2}`],
  ["tvly-", String.raw`tvly-(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9-]{20,}`],
  ["pcsk_", String.raw`pcsk_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_]{20,}`],
  ["ghs_", String.raw`ghs_[0-9]{1,20}_eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}`],
  ["bedrock-api-key-", String.raw`bedrock-api-key-[A-Za-z0-9+/]{100,}={0,2}`],
  ["cfk_", String.raw`cfk_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{40,}`],
  ["cfut_", String.raw`cfut_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{40,}`],
  ["cfat_", String.raw`cfat_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9_-]{40,}`],
  ["vcp_", String.raw`(?=[A-Za-z_]{1,80}[0-9])vcp_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9]{24,}(?![A-Za-z0-9])`],
  ["vci_", String.raw`(?=[A-Za-z_]{1,80}[0-9])vci_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9]{24,}(?![A-Za-z0-9])`],
  ["vca_", String.raw`(?=[A-Za-z_]{1,80}[0-9])vca_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9]{24,}(?![A-Za-z0-9])`],
  ["vcr_", String.raw`(?=[A-Za-z_]{1,80}[0-9])vcr_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9]{24,}(?![A-Za-z0-9])`],
  ["vck_", String.raw`(?=[A-Za-z_]{1,80}[0-9])vck_(?=[a-z_-]{0,40}[A-Z0-9])[A-Za-z0-9]{24,}(?![A-Za-z0-9])`],
  ["gh", String.raw`gh[pousr]_[A-Za-z0-9]{30,}(?![A-Za-z0-9])`],
  ["github_pat_", String.raw`github_pat_[A-Za-z0-9_]{40,}`],
  ["k_live_", String.raw`[sr]k_live_[A-Za-z0-9]{16,}(?![A-Za-z0-9])`],
  ["whsec_", String.raw`whsec_[A-Za-z0-9]{24,}(?![A-Za-z0-9])`],
  ["AKIA", String.raw`AKIA[0-9A-Z]{16}(?![A-Za-z0-9])`],
  ["ASIA", String.raw`ASIA[0-9A-Z]{16}(?![A-Za-z0-9])`],
  ["hf_", String.raw`hf_[A-Za-z0-9]{30,}(?![A-Za-z0-9])`],
  ["xox", String.raw`xox[abposr]-(?=[A-Za-z-]{0,20}[0-9])[A-Za-z0-9-]{16,}`],
  ["AIza", String.raw`AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9])`],
  ["gsk_", String.raw`gsk_[A-Za-z0-9]{40,}(?![A-Za-z0-9])`],
  ["xai-", String.raw`xai-[A-Za-z0-9]{40,}(?![A-Za-z0-9])`],
  ["sk-", String.raw`sk-(?=[A-Za-z]{0,31}[0-9])[A-Za-z0-9]{32,}(?![A-Za-z0-9])`],
];

/**
 * Text that a deploy refuses to ship, each with the words a finding names it by.
 * @type {[string, RegExp][]}
 */
export const DEPLOY_SECRETS = [
  ["an embedded private key", /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ["an API key", /\bsk-(?:ant-|proj-|live-|test-)[A-Za-z0-9_-]{16,}/],
  ["a live API key", /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/],
  ["a webhook secret", /\bwhsec_[A-Za-z0-9_-]{16,}/],
  ["a GitHub token", /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/],
  ["a GitHub personal access token", /\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ["a GitLab token", /\bglpat-[A-Za-z0-9_-]{16,}/],
  ["a Hugging Face token", /\bhf_[A-Za-z0-9]{20,}/],
  ["an AWS access key id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["a Slack token", /\bxox[baprs]-[A-Za-z0-9-]{16,}/],
  ["an npm token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["a connection URI with an embedded password", /\b(?:postgres(?:ql)?|rediss?|mongodb(?:\+srv)?):\/\/(?!(?:[^/\s:@]*\$\{\w{1,128}:[-?][^{}\s/:@]*\}){0,8}[^/\s:@]*(?::(?:\$?\{(?:\d{0,2}|[A-Za-z_$](?:[\w$.?!()[\]]|\[\\?["'][\w.-]{1,64}\\?["']\]|(?:get|getenv|env)\(\\?["'][\w.-]{1,64}\\?["']\)){0,200}(?::?-|:\?[\w.-]{0,64})?)\}|\$?\{\{[A-Za-z_$][\w$.]{0,200}\}\}|\$[A-Za-z_]\w{0,200}|%(?:\([\w.-]{1,64}\))?s|<[A-Za-z_][\w.-]{0,64}>|["'\x60]\+[A-Za-z_$](?:[\w$.?!()[\]]|\[\\?["'][\w.-]{1,64}\\?["']\]|(?:get|getenv|env)\(\\?["'][\w.-]{1,64}\\?["']\)){0,200}\+["'\x60]){1,16})?@(?![^/\s@"'\x60]{0,1000}@))[^/\s:@]+:[^/\s@]+@/i],
  ...KEY_SHAPES.map(([start, body, isInside]) => /** @type {[string, RegExp]} */ ([`a secret key (${start}...)`, new RegExp(isInside ? body : `\\b${STAND_IN}${body}`)]))
];

/** R6: every live key is documented in `keys`, and no file holds a credential value. */
export function checkKeys(manifest, walked, where, { published = false } = {}) {
  const out = [];
  const documented = new Set((Array.isArray(manifest.keys) ? manifest.keys : []).filter(isObject).map((key) => key.name));
  const live = Array.isArray(manifest.models?.live) ? manifest.models.live : [];
  for (const item of live) {
    for (const name of Array.isArray(item?.keys) ? item.keys : []) {
      if (!documented.has(name)) out.push(finding("R6", `${where}/omega.hub.json`, `${item.model} needs ${name}, which \`keys\` does not document`, `add { "name": "${name}", "why": ..., "get": ..., "for": "live", "secret": true } to keys`));
    }
  }
  return [...out, ...checkValues(walked, where, { published })];
}

/**
 * R6: no file holds a credential value. A finding names the file and the kind of value, never the text. An entry that is
 * out already (`published`) is held to the shapes it was published by.
 */
export function checkValues(walked, where, { published = false } = {}) {
  const out = [];
  for (const file of walked.files) {
    if (!isText(file.rel) || file.bytes > SOURCE_LIMITS.textBytes) continue;
    const text = readFileSync(file.abs, "utf8");
    const found = SECRET_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
    // One key is named once: the deploy's list has most of the shapes above in a form of its own.
    const other = published || found.some((label) => label !== HOME_PATH) ? undefined : DEPLOY_SECRETS.find(([, pattern]) => pattern.test(text));
    for (const label of other === undefined ? found : [...found, other[0]]) {
      out.push(finding("R6", `${where}/${file.rel}`, `holds what looks like ${label}`, "remove it; entries name keys, never values or personal paths"));
    }
  }
  return out;
}

/**
 * The digest of a set of files: sha256 over the sorted lines `<rel>\u0000<sha256 of the file>`,
 * joined with newlines, as `sha256:<hex>`.
 */
export function digestFiles(files) {
  const lines = files
    .map((file) => `${file.rel}\u0000${createHash("sha256").update(readFileSync(file.abs)).digest("hex")}`)
    .sort();
  return `sha256:${createHash("sha256").update(lines.join("\n")).digest("hex")}`;
}

/** The files a user copies: every file of `filesRoot` except the recording. */
export function copyableFiles(walked, castRel) {
  return walked.files.filter((file) => file.rel !== castRel);
}

export { lineCount };
