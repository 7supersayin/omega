import { expect, it, vi } from "vitest";
import { hasOnlyWheels, onlyWheelsHere } from "./pointing-devices.js";

const device = (name: string, facts: string): string =>
  `I: Bus=0003 Vendor=046d Product=c077 Version=0111\nN: Name="${name}"\nP: Phys=usb-0000\nH: Handlers=mouse0 event4 \n${facts}\n`;
const KEYBOARD = device(
  "AT Translated Set 2 keyboard",
  "B: PROP=0\nB: EV=120013\nB: KEY=402000007 ff803078f800d001",
);
const MOUSE = device(
  "Logitech USB Optical Mouse",
  "B: PROP=0\nB: EV=17\nB: KEY=ff0000 0 0 0 0\nB: REL=903\nB: MSC=10",
);
const TOUCHPAD = device(
  "ELAN0670:00 04F3:3150 Something",
  "B: PROP=5\nB: EV=1b\nB: ABS=2e0800000000003",
);
const OLD_TOUCHPAD = device("AlpsPS/2 ALPS GlidePoint", "B: PROP=0\nB: EV=b\nB: ABS=1000003");
const STICK = device("TPPS/2 IBM TrackPoint", "B: PROP=21\nB: EV=7\nB: REL=3");
// As a machine with a mouse at the old round plug says it.
const OLD_MOUSE = device("ImExPS/2 Generic Explorer Mouse", "B: PROP=1\nB: EV=7\nB: REL=143");
const BUTTON = device("Power Button", "B: PROP=0\nB: EV=3");

it("a computer with a mouse and nothing for fingers has only wheels", () => {
  for (const mouse of [MOUSE, OLD_MOUSE])
    expect(hasOnlyWheels([KEYBOARD, mouse, BUTTON].join("\n")), mouse).toBe(true);
});

it("one with a touchpad or a stick has not, also beside a mouse, and one without a wheel says nothing", () => {
  for (const other of [TOUCHPAD, OLD_TOUCHPAD, STICK])
    expect(hasOnlyWheels([KEYBOARD, MOUSE, other].join("\n")), other).toBe(false);
  for (const none of [
    "",
    "\n\n",
    "no such words",
    KEYBOARD + "\n" + BUTTON,
    MOUSE.replace("REL=903", "REL=3"),
    MOUSE.replace("REL=903", "REL=zz"),
  ])
    expect(hasOnlyWheels(none), none).toBe(false);
});

it("the file is read once, not at all on another system, and no answer is a no", async () => {
  const read = vi.fn((): string => {
    throw new Error("no such file");
  });
  expect(onlyWheelsHere("darwin", read)).toBe(false);
  expect(onlyWheelsHere("win32", read)).toBe(false);
  expect(read).not.toHaveBeenCalled();
  expect(onlyWheelsHere("linux", read)).toBe(false);
  expect(onlyWheelsHere("linux", read)).toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
  vi.resetModules();
  const again = await import("./pointing-devices.js");
  expect(again.onlyWheelsHere("linux", () => MOUSE)).toBe(true);
  expect(again.onlyWheelsHere("linux", read)).toBe(true);
});
