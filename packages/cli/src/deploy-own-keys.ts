// The keys that `omega deploy` signs in with, and what it says when one of them lies in the project: one concern. The file itself and a copy
// are left out of what is packed (@omega/agent-server's bundle-credentials.ts), and the deploy goes on. No line here holds a key.
import type { BundleCredentials } from "@omega/agent-server";
import { terminalText } from "./deploy-endpoint-output.js";
import type { DeployCommandIo } from "./deploy-command.js";
import { savedTargetKeyFiles } from "./deploy-targets.js";
import { ownField, regExpTest } from "./own-fields.js";

export function ownKeys(args: readonly string[], io: DeployCommandIo): BundleCredentials {
  return {
    files: () => [
      ...args.flatMap((arg, index) =>
        arg === "--token-file"
          ? args.slice(index + 1, index + 2)
          : arg.startsWith("--token-file=")
            ? [arg.slice("--token-file=".length)]
            : [],
      ),
      ...Object.keys(io.env).flatMap((name) => {
        const file = regExpTest(/^OMEGA_[A-Z_]*TOKEN_FILE$/, name)
          ? ownField(io.env, name)
          : undefined;
        return file ? [file] : [];
      }),
      ...savedTargetKeyFiles(io.env),
    ],
    found: ({ path, leftOut }) => {
      const name = terminalText(path);
      io.printError(
        leftOut
          ? `Left out: ${name}. It holds a key that you sign in with. If this project was deployed before, make a new key, to be safe.`
          : `Warning: ${name} holds a key that you sign in with, and it is packed. Take the key out of it: whoever can read the agent's files could use it.`,
      );
    },
  };
}
