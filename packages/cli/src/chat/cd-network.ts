/**
 * `/cd` ends this chat and starts it again in another folder. A start stops when its network rule and its list of hosts do
 * not go together, and then the person would be in neither chat. So `/cd` asks first, in the way that start does.
 */
import { LocalSandbox } from "@omega/core";
import { evaluateChatManagedLaunchPolicy, launchArgValue } from "./managed-launch-policy.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";

/** Why a chat with `args` would stop in `target` at its network rule; undefined when it would not. */
export function networkRuleRefusal(
  args: readonly string[],
  target: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const start = evaluateChatManagedLaunchPolicy({ args, workspaceRoot: target, env });
  if (!start.ok) return undefined; // Another rule than the network's: not asked here.
  try {
    new LocalSandbox(chatSandboxPolicy(target, start.sandboxPolicyOptions));
    return undefined;
  } catch (error) {
    const typed = launchArgValue(args, "--sandbox-network");
    const { name, egressAllowlist: hosts = [] } = start.profile ?? {};
    if (typed !== undefined && name !== undefined && hosts.length > 0)
      return `the permission profile ${name} has a list of hosts, and this chat was started with --sandbox-network ${typed}, which takes none. Choose another profile with /permission-profile, or start omega chat there without that option.`;
    return `the sandbox does not take the network settings of this chat there (${error instanceof Error ? error.message : String(error)}).`;
  }
}
