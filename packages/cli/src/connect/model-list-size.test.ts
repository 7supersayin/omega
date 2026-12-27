import { describe, expect, it } from "vitest";
import { compareNewest, familyOf, generationOf } from "../chat/tui/model-order.js";
import {
  isModelHidden,
  overlayModelsForVendor,
  type MergedModelRegistry,
} from "./model-registry-overlay.js";

/** A registry that counts how often one of its models is looked at. */
function registryOf(
  models: readonly object[],
  hide: readonly string[] = [],
): { registry: MergedModelRegistry; looks: () => number } {
  let looks = 0;
  const counted = new Proxy([...models], {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/u.test(key)) looks += 1;
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
  return {
    registry: { models: counted, hide } as unknown as MergedModelRegistry,
    looks: () => looks,
  };
}

describe("a service with thousands of models", () => {
  it("is listed by looking at each model once for a vendor", () => {
    const { registry, looks } = registryOf(
      Array.from({ length: 3_000 }, (_, at) => ({ id: `model-${at}`, provider: "Own" })),
    );
    expect(overlayModelsForVendor("own", registry)).toHaveLength(3_000);
    expect(overlayModelsForVendor("OWN", registry)).toHaveLength(3_000);
    expect(looks()).toBeLessThanOrEqual(3_000);
  });

  it("hides what isModelHidden hides, also of two entries for one model", () => {
    const models = [
      { id: "a", provider: "own" },
      { id: "b", provider: "own", hidden: true },
      { id: "b", provider: "own" },
      { id: "c-old", provider: "own" },
      { id: "d-old", provider: "own", hidden: false },
      { id: "a", provider: "other", hidden: true },
    ];
    const { registry } = registryOf(models, ["own/*-old"]);
    for (const vendor of ["own", "other", "nobody"]) {
      const plain = models.filter(
        (model) => model.provider === vendor && !isModelHidden(vendor, model.id, registry),
      );
      expect(overlayModelsForVendor(vendor, registry)).toEqual(plain);
    }
  });

  it("stands in the order that the names give when each pair is compared by itself", () => {
    const names = [
      "gpt-6.3",
      "openai/gpt-6.3",
      "gpt-6.3-mini",
      "claude-opus-5-6",
      "claude-haiku-4-5-20251001",
      "own-10",
      "own-9",
      "zephyr-2",
      "Alpha",
      "alpha-2",
      "o4",
      "meta-llama-3.3-70b",
    ];
    const sorted = [...names].sort(compareNewest);
    expect([...names].reverse().sort(compareNewest)).toEqual(sorted);
    expect(sorted.map(familyOf)).toEqual([
      "claude",
      "claude",
      "gpt",
      "gpt",
      "gpt",
      "o",
      "llama",
      "alpha",
      "alpha",
      "own",
      "own",
      "zephyr",
    ]);
    expect(sorted.filter((name) => familyOf(name) === "own")).toEqual(
      ["own-9", "own-10"].sort((one, other) => generationOf(other) - generationOf(one)),
    );
  });
});
