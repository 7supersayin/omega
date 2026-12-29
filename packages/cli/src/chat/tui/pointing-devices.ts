/**
 * Whether what scrolls on this computer can only be a wheel. Many terminals send the same report for a whole notch and for a small movement of
 * two fingers. Linux says in a file which devices there are, and where none has a surface for fingers a report is a notch. Everywhere else,
 * and where the file cannot be read, nobody knows it.
 */
import { readFileSync } from "node:fs";

/** A line for each fact of a device, an empty one between two of them. */
const DEVICES = "/proc/bus/input/devices";
/** `INPUT_PROP_POINTER`: it moves a pointer on the screen, as a touchpad and a stick do. A mouse at the old round plug has it too, and a wheel. */
const POINTER = 0n;
/** `REL_WHEEL`. */
const WHEEL = 8n;
const FOR_FINGERS = /touch ?pad|track ?pad|glide ?point/iu;

/** The kernel writes the bits as hexadecimal words, the last one first in worth. */
const hasBit = (words: string | undefined, bit: bigint): boolean => {
  const last = words?.trim().split(/\s+/u).at(-1) ?? "";
  return /^[\da-f]+$/iu.test(last) && ((BigInt(`0x${last}`) >> bit) & 1n) === 1n;
};

export function hasOnlyWheels(devices: string): boolean {
  const all = devices.split(/\n\s*\n/u).map((device) => ({
    name: /^N: Name="(.*)"/mu.exec(device)?.[1] ?? "",
    isPointer: hasBit(/^B: PROP=(.*)$/mu.exec(device)?.[1], POINTER),
    hasWheel: hasBit(/^B: REL=(.*)$/mu.exec(device)?.[1], WHEEL),
  }));
  return (
    all.some(({ hasWheel }) => hasWheel) &&
    !all.some(({ name, isPointer, hasWheel }) => (isPointer && !hasWheel) || FOR_FINGERS.test(name))
  );
}

let known: boolean | undefined;
/** The same for this computer, read once. */
export function onlyWheelsHere(
  platform: NodeJS.Platform = process.platform,
  read: () => string = () => readFileSync(DEVICES, "utf8"),
): boolean {
  if (platform !== "linux") return false;
  if (known === undefined)
    try {
      known = hasOnlyWheels(read());
    } catch {
      known = false;
    }
  return known;
}
