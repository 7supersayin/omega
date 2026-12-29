// The names a sign-in vouches for: what the project's `authenticate` returned for a caller, read by a closed list of fields. One
// concern. The handler is trusted, the request is not. Not every returned value counts: `role: "admin"` or `managerId: "dana"`
// would let a caller be somebody else, and names people choose for themselves (`name`, `preferred_username`) are nobody's proof.

import { comparable } from "./evidence.js";

export interface VouchedNames {
  /** Names of the caller. */
  readonly users: ReadonlySet<string>;
  /** Names that are given out again or counted per provider: they count unless the store shows them as somebody else's. */
  readonly weakUsers: ReadonlySet<string>;
  readonly workspaces: ReadonlySet<string>;
}

const IDS = ["id", "sub", "subject", "oid", "upn", "uid", "uuid", "userId", "user_id", "nameID"];
const EMAILS = ["email", "mail", "primaryEmail", "emails", "emailAddresses"];
const PHONES = ["phone_number"];
const WEAK = ["username", "login"];
const WORKSPACES = ["tid"].concat(
  ["workspace", "org", "organization", "tenant", "team"].flatMap((word) => [
    word,
    `${word}s`,
    `${word}Id`,
    `${word}Ids`,
    `${word}_id`,
    `${word}_ids`,
  ]),
);
/** Where a sign-in keeps its claims, one level down. */
const NESTED = ["claims", "user"];
const IDENTITY = ["id", "user_id", "userId", "sub", "email"];

const own = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== ""
    ? value
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : undefined;

const listed = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [value]);

/** How sign-ins say that an address was not checked: false, also as text or a number, or no time at which it was. */
const SAYS_NO = /^\s*(?:false|no|0)\s*$/i;
const saysNo = (value: unknown): boolean => value === false || SAYS_NO.test(text(value) ?? "");
const checks = (word: string): readonly string[] => {
  const capital = `${word[0]!.toUpperCase()}${word.slice(1)}`;
  return ["verified", "confirmed"].flatMap((done) => {
    const Done = `${done[0]!.toUpperCase()}${done.slice(1)}`;
    return [
      done,
      `${word}_${done}`,
      `${word}${Done}`,
      `${done}_${word}`,
      `is${capital}${Done}`,
      `is_${word}_${done}`,
    ];
  });
};
const TIMES = ["verified_at", "confirmed_at", "verifiedAt", "confirmedAt"];

/** Whether `value` says of its address, an e-mail's or a phone's `word`, that nobody has checked it. */
function isUnchecked(value: unknown, word: string): boolean {
  if (checks(word).some((key) => saysNo(own(value, key)))) return true;
  if (TIMES.some((time) => own(value, `${word}_${time}`) === null || own(value, time) === null))
    return true;
  const status = own(own(value, "verification"), "status");
  return typeof status === "string" && status !== "verified";
}

const SAYS_YES = /^\s*(?:true|yes|1)\s*$/i;
/** Whether `value` says of its e-mail address, by name, that somebody has checked it: true, also as text, or the time of it. */
const isMailChecked = (value: unknown): boolean =>
  checks("email").some((key) => {
    const mark = own(value, key);
    return /email/i.test(key) && (mark === true || SAYS_YES.test(text(mark) ?? ""));
  }) || TIMES.some((time) => text(own(value, `email_${time}`)) !== undefined);

/** The names in `value`: itself, those of a list, and of an object those under `keys`. */
const namesIn = (value: unknown, keys: readonly string[]): string[] =>
  listed(value).flatMap((item) => {
    const name = text(item);
    if (name !== undefined) return [name];
    return keys.flatMap((key) => text(own(item, key)) ?? []);
  });

const addressesIn = (item: unknown): string[] =>
  namesIn(item, ["email", "emailAddress", "address", "value"]).map(comparable);
const PHONE_WORDS = ["phone", "phone_number"];
const isPhoneUnchecked = (value: unknown): boolean =>
  PHONE_WORDS.some((word) => isUnchecked(value, word));
const isIdentityUnchecked = (identity: unknown): boolean =>
  isUnchecked(identity, "email") || isUnchecked(own(identity, "identity_data"), "email");

/**
 * Which names the sign-in itself calls addresses that nobody checked. A mark on one level or item holds for the address
 * wherever it stands: beside the claims, in an identity, or as a user name. A level's mark holds for every e-mail address, and
 * its word that its own address was checked goes before an older mark in an identity. An id is no address and stays.
 */
function doubts(
  levels: readonly unknown[],
  identities: readonly unknown[],
): (name: string) => boolean {
  const itemsOf = (fields: readonly string[]): unknown[] =>
    levels.flatMap((level) => fields.flatMap((field) => listed(own(level, field))));
  const isMailDoubted = levels.some((level) => isUnchecked(level, "email"));
  const isPhoneDoubted = levels.some(isPhoneUnchecked);
  const checked = new Set(
    levels
      .filter(isMailChecked)
      .flatMap((level) =>
        ["email", "mail", "primaryEmail"].flatMap((field) => addressesIn(own(level, field))),
      ),
  );
  const doubted = new Set([
    ...itemsOf(EMAILS)
      .filter((item) => isMailDoubted || isUnchecked(item, "email"))
      .flatMap(addressesIn),
    ...identities
      .filter(isIdentityUnchecked)
      .flatMap((identity) => namesIn(identity, IDENTITY).map(comparable))
      .filter((name) => name.includes("@") && !checked.has(name)),
    ...itemsOf(PHONES)
      .filter((item) => isPhoneDoubted || isPhoneUnchecked(item))
      .flatMap(addressesIn),
  ]);
  return (name) => doubted.has(name) || (isMailDoubted && name.includes("@"));
}

export function vouchedNames(id: string, attributes: unknown): VouchedNames {
  const levels = [attributes, ...NESTED.map((key) => own(attributes, key))];
  const identities = levels.flatMap((level) => listed(own(level, "identities")));
  const isDoubted = doubts(levels, identities);
  const named = (fields: readonly string[], keys: readonly string[]): string[] =>
    levels
      .flatMap((level) => fields.flatMap((field) => namesIn(own(level, field), keys)))
      .map(comparable);
  const sure = (names: readonly string[]): string[] => names.filter((name) => !isDoubted(name));
  const users = new Set([
    comparable(id),
    ...sure(named(IDS, [])),
    ...sure(named([...EMAILS, ...PHONES], ["email", "emailAddress", "address", "value"])),
  ]);
  const weakUsers = new Set(
    sure([
      ...named(WEAK, []),
      ...identities.flatMap((identity) => namesIn(identity, IDENTITY)).map(comparable),
    ]),
  );
  for (const name of users) weakUsers.delete(name);
  const workspaces = named(WORKSPACES, [
    "id",
    "workspaceId",
    "organizationId",
    "tenantId",
    "teamId",
  ]);
  return { users, weakUsers, workspaces: new Set(workspaces) };
}
