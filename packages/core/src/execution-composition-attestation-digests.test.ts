import { expect, it, vi } from "vitest";
import { createCanonicalAgentController } from "./canonical-agent-controller.js";
import { createCanonicalOmegaExecutionCompositionAttestation } from "./execution-composition-attestation.js";
import { ProviderRegistry } from "./models.js";
import { ToolRegistry } from "./tools.js";

it("reads the source of a mounted function once, however many messages a chat sends", () => {
  const execute = () => ({ ok: true });
  const controller = createCanonicalAgentController({
    runtimeOptions: {
      providers: new ProviderRegistry().register({
        id: "fixture-model",
        supports: ["text"],
        generate: async () => ({ content: "fixture response" }),
      }),
      tools: new ToolRegistry().register({
        name: "fixture_read",
        description: "Read a fixture.",
        inputSchema: { type: "object" },
        execute,
      }),
      sandboxFactory: () => ({
        mode: "local",
        run: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false }),
        readFile: async () => "",
        writeFile: async () => {},
        listFiles: async () => [],
        deleteFile: async () => {},
      }),
    },
    organProfileId: "omega-organ-profile/execution-composition-test-v1",
    budgetMode: "unbounded",
  });
  const attest = () =>
    createCanonicalOmegaExecutionCompositionAttestation({
      controller,
      agent: {
        id: "a",
        name: "A",
        instructions: "Read.",
        model: "fixture-model",
        tools: ["fixture_read"],
      },
      mountedToolNames: ["fixture_read"],
      executionId: "execution-1",
      surface: {
        surfaceName: "fixture-local",
        presentationMode: "fixture-presentation/v1",
        transportMode: "fixture-transport/v1",
      },
      modelRoute: { providerId: "fixture-model" },
      memoryContext: { mode: "in-memory" },
      societyDeclaration: { mode: "single-agent" },
      sandboxIdentity: { kind: "local" },
      rsi: { enabled: false, state: { mode: "disabled" } },
    });
  const mounted = controller.runtime.tools.list()[0]!.execute;
  const read = vi.spyOn(Function.prototype, "toString");
  const all = [attest(), attest(), attest()];
  const times = read.mock.contexts.filter((one) => one === mounted).length;
  read.mockRestore();
  expect(times).toBe(1);
  expect(new Set(all.map((one) => one.compositionFingerprint)).size).toBe(1);
});
