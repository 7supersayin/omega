import { describe, expect, it, vi } from "vitest";
import { askedOnceAtExit, createTuiExitText, registerTuiExitEpilogue } from "./exit-epilogue.js";

describe("the texts of an exit", () => {
  it("ask for the processes once for all three, and again at the next exit", async () => {
    const list = vi.fn(() => ["a task"]);
    const processes = askedOnceAtExit(list);
    const controller = {};
    registerTuiExitEpilogue(controller, (save) => `${save}: ${processes().join(", ")}`);
    const write = vi.fn();
    const texts = createTuiExitText(controller, write);
    texts.read();
    expect(list).toHaveBeenCalledTimes(1);
    texts.print();
    expect(write).toHaveBeenCalledWith("saved: a task");
    await Promise.resolve();
    texts.read();
    expect(list).toHaveBeenCalledTimes(2);
  });
});
