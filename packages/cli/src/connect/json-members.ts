/**
 * Some members of a big JSON object, without parsing the rest of it and without holding the event loop.
 *
 * `JSON.parse` of the 7.5 MB that models.dev answers takes 40 to 60 ms in one go, on a start in which somebody types already. Here the bytes are
 * walked through: a string is passed with one native search for its end, what nobody wants is never made, and between two slices waiting
 * keys are read.
 */

const [QUOTE, BACKSLASH, COLON, COMMA, OPEN, CLOSE, OPEN_LIST, CLOSE_LIST] = [
  0x22, 0x5c, 0x3a, 0x2c, 0x7b, 0x7d, 0x5b, 0x5d,
];
/** So many bytes are walked through before waiting input is read: well under a millisecond. */
const SLICE_BYTES = 256 * 1024;

const inputTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const isBlank = (byte: number | undefined): boolean =>
  byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;

function broken(at: number): never {
  throw new SyntaxError(`Unexpected end or sign in JSON at byte ${at}`);
}

function behindBlanks(bytes: Buffer, from: number): number {
  let at = from;
  while (isBlank(bytes[at])) at += 1;
  return at;
}

/** The first byte behind the string that begins at `from`. */
function behindString(bytes: Buffer, from: number): number {
  let end = bytes.indexOf(QUOTE, from + 1);
  while (end >= 0) {
    let slashes = 0;
    while (bytes[end - 1 - slashes] === BACKSLASH) slashes += 1;
    if (slashes % 2 === 0) return end + 1;
    end = bytes.indexOf(QUOTE, end + 1);
  }
  return broken(bytes.length);
}

/** The first byte behind the value that begins at `from`. */
function behindValue(bytes: Buffer, from: number): number {
  const first = bytes[from];
  if (first === QUOTE) return behindString(bytes, from);
  if (first !== OPEN && first !== OPEN_LIST) {
    let at = from;
    while (
      at < bytes.length &&
      !isBlank(bytes[at]) &&
      bytes[at] !== COMMA &&
      bytes[at] !== CLOSE &&
      bytes[at] !== CLOSE_LIST
    )
      at += 1;
    return at === from ? broken(at) : at;
  }
  let depth = 0;
  for (let at = from; at < bytes.length; ) {
    const byte = bytes[at];
    if (byte === QUOTE) {
      at = behindString(bytes, at);
      continue;
    }
    if (byte === OPEN || byte === OPEN_LIST) depth += 1;
    else if (byte === CLOSE || byte === CLOSE_LIST) depth -= 1;
    at += 1;
    if (depth === 0) return at;
  }
  return broken(bytes.length);
}

/**
 * The members of the object in `bytes` whose key `isWanted`, parsed. Of a member named in `inside` only the members it asks for are parsed,
 * by the same rule. Throws a SyntaxError where the object ends too early or something else stands there; what is wrong within a member that
 * nobody wants is not noticed.
 */
export async function jsonMembers(
  bytes: Buffer,
  isWanted: (key: string) => boolean,
  inside: Readonly<Record<string, (key: string) => boolean>> = {},
): Promise<Record<string, unknown>> {
  const found: [string, unknown][] = [];
  let at = behindBlanks(bytes, bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0);
  if (bytes[at] !== OPEN) broken(at);
  at = behindBlanks(bytes, at + 1);
  let heardAt = at;
  while (bytes[at] !== CLOSE) {
    if (bytes[at] !== QUOTE) broken(at);
    const keyEnd = behindString(bytes, at);
    const key = JSON.parse(bytes.toString("utf8", at, keyEnd)) as string;
    at = behindBlanks(bytes, keyEnd);
    if (bytes[at] !== COLON) broken(at);
    at = behindBlanks(bytes, at + 1);
    const end = behindValue(bytes, at);
    if (isWanted(key)) {
      const part = bytes.subarray(at, end);
      const isAsked = Object.hasOwn(inside, key) ? inside[key] : undefined;
      found.push([
        key,
        isAsked !== undefined && part[0] === OPEN
          ? await jsonMembers(part, isAsked)
          : (JSON.parse(part.toString("utf8")) as unknown),
      ]);
    }
    at = behindBlanks(bytes, end);
    if (bytes[at] === COMMA) {
      at = behindBlanks(bytes, at + 1);
      if (bytes[at] !== QUOTE) broken(at);
    } else if (bytes[at] !== CLOSE) broken(at);
    if (at - heardAt >= SLICE_BYTES) {
      heardAt = at;
      await inputTurn();
    }
  }
  if (behindBlanks(bytes, at + 1) !== bytes.length) broken(at + 1);
  return Object.fromEntries(found);
}
