/**
 * The model-aware `/effort` and `/fast` argument menus for the full-screen terminal, built from the live
 * status the controller sends (`effortLevels`, `speed`): the `/effort` menu lists ONLY the levels of thinking the
 * current model takes, the one in use marked; the `/fast` menu says what on and off mean on this model. Speed is no
 * level, so neither names the other. With no model facts yet, the fixed menus stay.
 */
import { chatEffortLevelGloss, isChatNativeEffortLevel } from "../model-effort-profile.js";
import type { SlashArgChoice, SlashArgChoiceOverrides } from "./slash-args.js";
import type { TuiStatus } from "./types.js";

type EffortStatus = Pick<TuiStatus, "effort" | "effortLevels" | "effortOff" | "effortSendsNone" | "effortModelDecides" | "speed">;

/** The `/effort` menu rows for the current model, or undefined when the model is not known yet. */
export function effortSlashArgChoices(status: EffortStatus): readonly SlashArgChoice[] | undefined {
  if (status.effortLevels === undefined) return undefined;
  const inUse = status.effortModelDecides === true ? undefined : status.effort;
  const rows: SlashArgChoice[] = status.effortOff === true
    ? [{ value: status.effortSendsNone ? "none" : "off", summary: `${inUse === "off" ? "in use · " : ""}${status.effortSendsNone ? "disable reasoning" : "no reasoning; send no effort setting"}` }]
    : [];
  rows.push(...status.effortLevels
    .filter(isChatNativeEffortLevel)
    .map((level) => ({
      value: level,
      summary: `${level === inUse ? "in use · " : ""}${chatEffortLevelGloss(level)}`,
    })));
  return rows;
}

/** The `/fast` menu rows for the current model, or undefined when it is not known yet. */
export function fastSlashArgChoices({ speed }: EffortStatus): readonly SlashArgChoice[] | undefined {
  if (speed === undefined) return undefined;
  return [
    { value: "on", summary: `${speed.on ? "in use · " : ""}${speed.short}` },
    { value: "off", summary: `${speed.on ? "" : "in use · "}standard speed` },
    { value: "status", summary: "show the speed of now" },
  ];
}

/** Both overrides for the composer, empty until the controller has described the current model. */
export function modelAwareSlashArgChoices(status: EffortStatus): SlashArgChoiceOverrides {
  const effort = effortSlashArgChoices(status);
  const fast = fastSlashArgChoices(status);
  return {
    ...(effort !== undefined ? { "/effort": effort } : {}),
    ...(fast !== undefined ? { "/fast": fast } : {}),
  };
}
