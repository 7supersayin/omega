import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.resetModules());

/** The module with its `Object.defineProperty` counted: a guarded copy of a pattern takes ten of them and more. */
async function counted() {
  const defined = { count: 0 };
  const define = Object.defineProperty;
  Object.defineProperty = ((target: object, ...rest: [PropertyKey, PropertyDescriptor]) => {
    if (target instanceof RegExp) defined.count += 1;
    return define(target, ...rest);
  }) as typeof Object.defineProperty;
  try {
    vi.resetModules();
    return { defined, helpers: await import("./own-fields.js") };
  } finally {
    Object.defineProperty = define;
  }
}

describe("a pattern that is written inside a function", () => {
  it("is copied once, not at each call", async () => {
    const { defined, helpers } = await counted();
    helpers.regExpTest(/\d{6,}/u, "first");
    const forOne = defined.count;
    expect(forOne).toBeGreaterThan(0);
    for (let at = 0; at < 500; at += 1)
      expect(helpers.regExpTest(/\d{6,}/u, `word ${at}`)).toBe(false);
    expect(defined.count).toBe(forOne);
  });

  it("keeps its own flags and its own place", async () => {
    const { helpers } = await counted();
    expect([helpers.regExpTest(/abc/u, "ABC"), helpers.regExpTest(/abc/iu, "ABC")]).toEqual([
      false,
      true,
    ]);
    const [first, second] = [/a/gu, /a/gu];
    expect(helpers.regExpExec(first, "aXa")?.index).toBe(0);
    expect(helpers.regExpExec(second, "aXa")?.index).toBe(0);
    expect(helpers.regExpExec(first, "aXa")?.index).toBe(2);
    expect([first.lastIndex, second.lastIndex]).toEqual([3, 1]);
  });

  it("can be used again while it is in use", async () => {
    const { helpers } = await counted();
    const answer = helpers.regExpReplace("a-a", /a/gu, () =>
      helpers.regExpReplace("aa", /a/gu, "b"),
    );
    expect(answer).toBe("bb-bb");
  });
});
