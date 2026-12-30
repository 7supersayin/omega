import type { AccountPoolStrategy } from "./providers/account.js";
import { OmegaProviderStore } from "./providers/provider-store.js";
import { listPooledAccountStatuses } from "./providers/account-pool.js";

export interface AccountsCommandIo {
  readonly stdout?: { write(chunk: string): unknown };
  readonly stderr?: { write(chunk: string): unknown };
  readonly env?: NodeJS.ProcessEnv;
  readonly isTty?: boolean;
  readonly store?: OmegaProviderStore;
  readonly prompt?: (question: string, opts?: { readonly masked?: boolean }) => Promise<string>;
}

function valueAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index >= 0) return args[index + 1];
  const inline = args.find((arg) => arg.startsWith(`${flag}=`));
  return inline?.slice(flag.length + 1);
}

function write(io: AccountsCommandIo, text: string): void {
  (io.stdout ?? process.stdout).write(text);
}
function writeErr(io: AccountsCommandIo, text: string): void {
  (io.stderr ?? process.stderr).write(text);
}
function accountSelector(args: readonly string[]): string | undefined {
  return args.find((arg, index) => index > 0 && !arg.startsWith("-"));
}
function safeStrategy(value: string | undefined): AccountPoolStrategy | undefined {
  return value === "fill_first" ||
    value === "round_robin" ||
    value === "least_used" ||
    value === "random"
    ? value
    : undefined;
}

const USAGE = [
  "omega accounts <list|add|use|remove|rm|strategy|reset-cooldown>",
  "",
  "  list [--provider <vendor>] [--json]",
  "  add <vendor> [--label <name>]       run omega login <vendor> --add",
  "  use <account-id-or-label>",
  "  remove|rm <account-id-or-label>",
  "  strategy [<vendor>] <fill_first|round_robin|least_used|random>",
  "  reset-cooldown [<account-id-or-label>]",
].join("\n");

export async function accountsCommand(
  args: readonly string[],
  io: AccountsCommandIo = {},
): Promise<number> {
  const sub = args[0] ?? "list";
  const env = io.env ?? process.env;
  const store = io.store ?? new OmegaProviderStore({ env });
  if (sub === "help" || sub === "--help" || sub === "-h") {
    write(io, `${USAGE}\n`);
    return 0;
  }
  try {
    if (sub === "list") {
      const provider = valueAfter(args, "--provider");
      const statuses = await listPooledAccountStatuses(
        store,
        provider === undefined ? {} : { providerId: provider },
      );
      const now = Date.now();
      if (args.includes("--json")) {
        write(io, `${JSON.stringify(statuses)}\n`);
      } else if (statuses.length === 0) {
        write(io, "No pooled accounts configured. Add one with: omega accounts add <vendor>\n");
      } else {
        for (const [index, row] of statuses.entries()) {
          const reset = Math.max(row.quotaExhaustedUntil ?? 0, row.cooldownUntil ?? 0);
          const resetInMs = reset > 0 ? Math.max(0, reset - now) : undefined;
          const resetText =
            resetInMs === undefined ? "" : ` reset in ${Math.ceil(resetInMs / 1000)}s`;
          write(
            io,
            `${index + 1}. ${row.id}  ${row.label}  ${row.providerId}  ${row.authMethod}  ${row.status}${row.active ? " default" : ""}${resetText}  requests=${row.requestCount ?? 0}\n`,
          );
        }
      }
      return 0;
    }
    if (sub === "add") {
      const vendor = args[1];
      if (vendor === undefined || vendor.startsWith("-")) {
        writeErr(io, "Usage: omega accounts add <vendor> [--label <name>]\n");
        return 2;
      }
      const { loginCommand } = await import("./auth-command.js");
      const label = valueAfter(args, "--label");
      const configDir = valueAfter(args, "--config-dir");
      return await loginCommand(
        [
          vendor,
          "--add",
          ...(label === undefined ? [] : ["--label", label]),
          ...(configDir === undefined ? [] : ["--config-dir", configDir]),
        ],
        {
          stdout:
            io.stdout === undefined
              ? process.stdout
              : {
                  write: (chunk: string) => {
                    io.stdout?.write(chunk);
                    return true;
                  },
                },
          stderr:
            io.stderr === undefined
              ? process.stderr
              : {
                  write: (chunk: string) => {
                    io.stderr?.write(chunk);
                    return true;
                  },
                },
          env,
          ...(io.isTty !== undefined ? { isTty: io.isTty } : {}),
          ...(io.prompt !== undefined ? { prompt: io.prompt } : {}),
        },
      );
    }
    if (sub === "use") {
      const selector = accountSelector(args);
      if (selector === undefined) {
        writeErr(io, "Usage: omega accounts use <account-id-or-label>\n");
        return 2;
      }
      const view = await store.list();
      const account = view.accounts.find(
        (candidate) => candidate.id === selector || candidate.label === selector,
      );
      if (account === undefined) {
        writeErr(io, `No provider account matches "${selector}".\n`);
        return 1;
      }
      if (!(await store.setDefault(account.providerId, account.id))) {
        writeErr(io, "Could not set the provider default.\n");
        return 1;
      }
      write(io, `Default account for ${account.providerId}: ${account.label} (${account.id})\n`);
      return 0;
    }
    if (sub === "remove" || sub === "rm") {
      const selector = accountSelector(args);
      if (selector === undefined) {
        writeErr(io, "Usage: omega accounts remove <account-id-or-label>\n");
        return 2;
      }
      const view = await store.list();
      const account = view.accounts.find(
        (candidate) => candidate.id === selector || candidate.label === selector,
      );
      if (account === undefined || !(await store.removeAccount(account.id))) {
        writeErr(io, `No provider account matches "${selector}".\n`);
        return 1;
      }
      write(io, `Removed provider account ${account.label} (${account.id}).\n`);
      return 0;
    }
    if (sub === "strategy") {
      const values = args.slice(1).filter((arg) => !arg.startsWith("-"));
      const mode = safeStrategy(values.at(-1));
      if (mode === undefined) {
        writeErr(
          io,
          "Usage: omega accounts strategy [<vendor>] <fill_first|round_robin|least_used|random>\n",
        );
        return 2;
      }
      const provider = values.length > 1 ? values[0] : undefined;
      const target = store as unknown as {
        setStrategy?: (
          providerId: string | undefined,
          strategy: AccountPoolStrategy,
        ) => Promise<boolean>;
      };
      if (target.setStrategy === undefined || !(await target.setStrategy(provider, mode))) {
        writeErr(io, "Could not persist the account pool strategy.\n");
        return 1;
      }
      write(
        io,
        `Account pool strategy${provider === undefined ? "" : ` for ${provider}`}: ${mode}\n`,
      );
      return 0;
    }
    if (sub === "reset-cooldown") {
      const selector = accountSelector(args);
      const target = store as unknown as {
        resetCooldown?: (accountId?: string) => Promise<number>;
      };
      if (target.resetCooldown === undefined) {
        writeErr(io, "Account cooldown reset is unavailable in this store.\n");
        return 1;
      }
      let accountId = selector;
      if (selector !== undefined) {
        const view = await store.list();
        accountId = view.accounts.find(
          (candidate) => candidate.id === selector || candidate.label === selector,
        )?.id;
        if (accountId === undefined) {
          writeErr(io, `No provider account matches "${selector}".\n`);
          return 1;
        }
      }
      const count = await target.resetCooldown(accountId);
      write(io, `Reset cooldown for ${count} account${count === 1 ? "" : "s"}.\n`);
      return 0;
    }
    writeErr(io, `Unknown accounts subcommand "${sub}".\n${USAGE}\n`);
    return 2;
  } catch (error) {
    writeErr(
      io,
      `${error instanceof Error ? error.message : "Could not manage provider accounts."}\n`,
    );
    return 1;
  }
}

export { USAGE as ACCOUNTS_USAGE };
