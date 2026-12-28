/**
 * What stands in the list "Accounts": every account, key and model server that Omega can use now, whichever file or variable it comes from,
 * each with who pays, and what can be done with one of them.
 */
import type { PublicProviderSummary } from "../../auth/keyring.js";
import type { ConnectVendor } from "../../connect/store.js";
import { vendorEnvApiKey } from "../../connect/vendor-metadata.js";
import { ownField } from "../../own-fields.js";
import { accountName, keyPlace, makerName } from "../ended-access.js";
import type { PickRow } from "./components/PickList.js";
import type { TuiModelOption } from "./types.js";

export const ACCOUNTS_TITLE = "Accounts";
export const ADD_ACCOUNT = "Add an account or a key";

export type AccountStep = "use" | "models" | "test" | "sign-in" | "sign-out";

export interface AccountsHost {
  readonly options: readonly TuiModelOption[];
  /** The name that a service gave for the account, such as an email address. */
  readonly named?: (vendor: string) => string | undefined;
  readonly isInUse: (vendor: string) => boolean;
  readonly env: NodeJS.ProcessEnv;
  /** The address of a server that the person added, and undefined for every other account. */
  readonly address?: (vendor: string) => string | undefined;
}

/** The ones that Omega can use. The stand-in without a model is none. */
export const connectedAccounts = (options: readonly TuiModelOption[]): readonly TuiModelOption[] =>
  options.filter((option) => option.configured && option.vendor !== "echo");

const vendorOf = ({ provider }: PublicProviderSummary): string =>
  provider === "future-agi" ? "gateway" : provider;

/** `options` with the sign-ins that stand only in Omega's own list of them (auth.json). */
export function withSavedSignIns(
  options: readonly TuiModelOption[],
  saved: readonly PublicProviderSummary[],
): readonly TuiModelOption[] {
  const known = new Set(connectedAccounts(options).map(({ vendor }) => vendor));
  return [
    ...options,
    ...saved
      .filter((entry) => entry.connected && !known.has(vendorOf(entry)))
      .map(
        (entry): TuiModelOption => ({
          vendor: vendorOf(entry),
          label: entry.label,
          defaultModel: "",
          configured: true,
          via: "connect",
          authMode: entry.authMethod?.startsWith("oauth") === true ? "oauth" : "apiKey",
          ...(entry.expired && !entry.hasRefreshToken ? { ended: "sign-in ended" } : {}),
        }),
      ),
  ];
}

/** What each of them is called by its service. */
export const namesOfSaved =
  (saved: readonly PublicProviderSummary[]) =>
  (vendor: string): string | undefined => {
    const entry = saved.find((one) => one.connected && vendorOf(one) === vendor);
    return entry?.orgName ?? entry?.accountLabel;
  };

/** Whether `/login` begins with this list: something is connected that a person chose, not only a server that happens to run. */
export const hasAccounts = (
  options: readonly TuiModelOption[],
  isInUse: (vendor: string) => boolean,
): boolean =>
  connectedAccounts(options).some(({ via, vendor }) => via !== "local" || isInUse(vendor));

const isPlan = ({ authMode }: TuiModelOption): boolean => authMode === "oauth";

const nameOf = (option: TuiModelOption, address?: string): string => {
  if (address !== undefined) return new URL(address).host;
  if (option.vendor === "gateway") return "Future AGI";
  if (option.credential === "local-cli") return "Claude Code";
  if (option.via === "local") return option.label.replace(/ \(local\)$/u, "");
  return isPlan(option) ? accountName(option.vendor) : makerName(option.vendor);
};

/** Who pays, or where it comes from. */
function whatItIs(option: TuiModelOption, env: NodeJS.ProcessEnv, address?: string): string {
  if (address !== undefined) return "a server that you added";
  if (option.vendor === "gateway") return "your company's gateway";
  if (option.credential === "local-cli") return "your Claude plan, through the claude program";
  if (option.via === "local") return "runs on this computer";
  if (isPlan(option)) return "your plan";
  if (option.via !== "env") return "a saved key";
  // A key that Omega found and may not use yet pays for nothing: its variable has it all the same.
  const place =
    keyPlace({ vendor: option.vendor, source: "env" }, env) ??
    vendorEnvApiKey(option.vendor as ConnectVendor, env)?.envVar;
  return `a key, from ${place ?? "the environment"}`;
}

export function accountRows({ options, isInUse, env, named, address }: AccountsHost): readonly PickRow[] {
  return [
    { id: "add", words: ADD_ACCOUNT },
    ...connectedAccounts(options).map((option) => ({
      id: option.vendor,
      words: nameOf(option, address?.(option.vendor)),
      more:
        option.ended ?? [named?.(option.vendor), whatItIs(option, env, address?.(option.vendor))].filter(Boolean).join(" · "),
      isNow: isInUse(option.vendor),
      warns: option.ended !== undefined,
    })),
  ];
}

/** Where the mark stands at first: on an account that has ended, since that one needs the person, else on the first row. */
export const firstAccountMarked = (
  options: readonly TuiModelOption[],
  needsOne = false,
): string => {
  const accounts = connectedAccounts(options);
  const ended = accounts.find((account) => account.ended !== undefined);
  return (
    (needsOne ? accounts.find((account) => account.ended === undefined) : ended)?.vendor ?? "add"
  );
};

/** What can be done with one of them. What Omega cannot take away is not offered: a variable, a server, the sign-in of another program. */
export function accountSteps(
  option: TuiModelOption,
  isInUse: boolean,
  address?: string,
): readonly { readonly id: AccountStep; readonly words: string }[] {
  if (address !== undefined)
    return [
      ...(option.ended === undefined && !isInUse ? [{ id: "use" as const, words: "Use this one" }] : []),
      { id: "test", words: "Test it now" },
      { id: "sign-in", words: "Give it another key" },
      { id: "sign-out", words: "Remove it" },
    ];
  const isOmegas = option.via === "connect" || option.vendor === "gateway";
  const again =
    isPlan(option) || option.vendor === "gateway" ? "Sign in again" : "Paste another key";
  return [
    ...(option.ended === undefined && !isInUse
      ? [{ id: "use" as const, words: "Use this one" }]
      : []),
    ...(option.via === "local"
      ? isInUse
        ? [{ id: "models" as const, words: "Choose another model" }]
        : []
      : [{ id: "sign-in" as const, words: again }]),
    ...(isOmegas
      ? [
          {
            id: "sign-out" as const,
            words: isPlan(option) || option.vendor === "gateway" ? "Sign out" : "Remove this key",
          },
        ]
      : []),
  ];
}

/** Whether all of what is to be deleted are keys, as {@link signInName} calls them: nobody signs out of a key. */
export const isOnlyKeys = (names: readonly string[]): boolean =>
  names.length > 0 && names.every((name) => name.endsWith(" key"));

/** What a saved sign-in or key is called where it is to be deleted. */
export function signInName(vendor: string, saved: unknown, address?: string): string {
  if (address !== undefined) return `${new URL(address).host} and its key`;
  const isPlanOfIt =
    saved !== null && typeof saved === "object" && ownField(saved, "authMode") === "oauth";
  return isPlanOfIt ? `the sign-in to ${accountName(vendor)}` : `the ${makerName(vendor)} key`;
}

export const accountTitle = (option: TuiModelOption, address?: string): string =>
  nameOf(option, address);
